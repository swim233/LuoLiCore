import { setTimeout as sleep } from 'node:timers/promises';
import {
  TelegramAdapter,
  type TelegramAdapterConfig,
  type TelegramCallbackQuery,
  type TelegramUpdate,
  type TelegramUser,
} from '@chat-adapter/telegram';
import type { ChatInstance, Logger as ChatLogger, WebhookOptions } from 'chat';
import type { Logger } from '../core/index.js';
import { createArrivals, type ArrivalInfo, type Arrivals } from './arrivals.js';
import { chatPhotoOf, profilePhotoOf, type AvatarSubject, type FetchedAvatar } from './avatars.js';
import type { Button } from './confirm.js';
import { FileSendError, type ChatAction, type FileRequest } from './files.js';
import type { MessageEntity } from './footer.js';
import type { ChatPermissions } from './members.js';
import type { MenuCommand, MenuScope } from './menu.js';
import { displayName, senderOf, type TelegramRaw } from './message.js';
import { RichMessageError, type InputRichMessage } from './rich.js';
import {
  createTelegramTransport,
  encodeMultipart,
  formParts,
  type FormPart,
  type RequestKind,
  type TelegramBody,
  type TelegramTransport,
} from './transport.js';

/**
 * 按我们的需要调整的 Telegram 适配器（依赖 4.43.0 的内部实现，升级 SDK 前要重新核对这几处）：
 * - 不让 Chat SDK 再存一份线程历史：会话正本归核心（ADR-0003）。
 * - 不缓存收发过的消息：适配器默认把每条消息都留在内存里且每次重新排序，常驻进程会越积越多；
 *   我们不用 fetchMessages 等依赖缓存的接口。
 * - 私聊来消息时不自动发「正在输入」：白名单外的人也会看到；输入状态由前端在回复时自己发。
 * - 同一个聊天的更新（消息、编辑、指令）照收到的先后逐条处理，相册排在它第一条的位置上（ADR-0020，
 *   记账在 arrivals.ts）：一批更新默认并行派发，后到的消息可能先记录；相册还要攒齐，晚得更多。
 *   - 收到的那一刻在 getUpdates 的结果里登记（telegramFetch）：轮询（pollingLoop）把相册先攒着，
 *     processUpdate 至少晚 1 秒才看到它们，同一批里别的更新却马上处理。
 *   - 轮询要等一批里不是相册的更新都处理完（processPollingUpdates），之后的循环里才去处理攒着的相册。
 *     所以排在攒着的相册后面的更新，交还给轮询的 promise 不能包含等相册的那一段，否则互相等死：
 *     这样的更新在后台处理（见 processInOrder）。哪些更新被攒着照 pollingGroup 的规则（message、
 *     edited_message 带 media_group_id；我们不设 allowedUserIds），它是私有方法，这里另写一份。
 *   - 相册的各条由基类的 processIncomingMediaGroup 再攒 1 秒、合成一条派发，派发的那一条的处理
 *     包含我们的 handler：各条的处理都结束了相册才算处理完。
 *   - 停止（disconnect）：轮询停下以后，它不会再交出攒着的相册；排在后面、在后台的更新在 Chat SDK
 *     的状态关掉之前处理完（chat.shutdown 先 disconnect 适配器，再关状态），不再等那些相册。
 * - 启动时先立即取回离线积压（不长轮询），积压处理完时兑现 caughtUp：轮询拉下一批时，积压里
 *   轮询自己等着的已经处理完；攒着的相册、在后台处理的，等它们处理完（或过了上限）。
 * - 相册：适配器攒齐后只派发一条（原始数据只有最后一条），各条原始消息另记一份，由 takeAlbum 取回。
 *   相册某一条的编辑不再攒成相册，按单条派发（轮询照样先攒着它一会儿）。
 * - 下载文件：公开基类的 downloadFile。
 * - 取头像（fetchAvatar，面板用）：经 telegramFetch 调 getChat、getUserProfilePhotos，下载同上。
 * - 登记、撤掉指令菜单：setCommands（setMyCommands）、deleteCommands（deleteMyCommands）。过一会儿可能会好的失败
 *   （transientFailure）按错误类的名字认（AdapterRateLimitError、NetworkError），429 要等多久取它的 retryAfter
 *   （Telegram 给的 retry_after，秒），依赖 4.43.0 的 throwTelegramApiError，升级前要核对。
 * - 发富文本消息（postRichMessage）：直接用 telegramFetch 调 sendRichMessage，不经过 postMessage
 *   （它只在消息是 Markdown 时自己试富文本，传字符串时发普通消息）；聊天、话题、引用的参数用基类的
 *   resolveThreadId、buildChatTargetParams、buildReplyParameters 拼。失败按基类换成的错误类的名字
 *   （ResourceNotFoundError、ValidationError、PermissionError）分出不认识接口、拒收两种，
 *   依赖 4.43.0 的 telegramFetch、这几个方法和这些名字，升级前要核对。
 * - 发带格式标记的普通消息（postTextMessage，尾部的斜体、压缩和清空提示的格式）：同样直接用
 *   telegramFetch 调 sendMessage，参数用同样的几个方法拼。postMessage 会改动文字（把 {{emoji:名字}}
 *   换成 emoji、超长时截断），entities 的 offset 就对不上了。不带格式标记的普通消息照旧走 postMessage、
 *   reply。
 * - 发文件（postFiles，ADR-0024）：自己编 multipart（transport.ts 的 encodeMultipart，写法同原来交给 fetch 的
 *   FormData；聊天和话题用 appendChatTargetToFormData 写进一个 FormData 再取出来，引用和相册的 media 照基类的做法
 *   JSON.stringify 成字段，文件的字节不复制），按上传的时限发（看进展，见 transport.ts）。不用 postMessage：它的
 *   files 一律当文件发，attachments 不带时长、没有动图。失败时要知道 Telegram 返回的 error_code：覆盖
 *   throwTelegramApiError，在它抛出的错误上记下（errorCodes）。发送的状态（chatAction）经 telegramFetch 调
 *   sendChatAction（startTyping 只发 typing）。依赖 4.43.0 的 appendChatTargetToFormData、throwTelegramApiError、
 *   isAbortError，升级前要核对。
 * - 按钮的点击（handleCallbackQuery，ADR-0048）：基类收到就回一个空的应答，之后再弹字就弹不出来了，所以整份接管，交给
 *   onCallbackQuery，由它应答。它马上返回，后面的在后台做，不拖住轮询。依赖 4.43.0 的 collectUpdateTasks 把 callback_query
 *   交给这个方法，升级前要核对。
 * - 到 Telegram 的请求（ADR-0024）：整份接管 telegramFetch，不再用基类那一份（它用全局的 fetch，
 *   Node 和 api.telegram.org 协商成 HTTP/2，全部请求挤在一条连接上，连接坏了要等 300 秒）。请求经 transport.ts
 *   的连接池（只用 HTTP/1.1，按种类给时限，上传看进展）。照基类的样子收尾：网址是 apiBaseUrl 加 bot、token
 *   （staticBotToken，没有时 resolveBotToken）和方法名，POST 一份 JSON（FormData 编成 multipart）；被中止
 *   （isAbortError）原样抛出，网络错误、超时换成 NetworkError「Network error calling Telegram 方法」，响应
 *   不是 JSON 是「Failed to parse Telegram API response for 方法」（originalError 是记着状态码的
 *   UnparsableResponseError），状态码不是 2xx 或 ok 不是 true 交给
 *   throwTelegramApiError，没有 result 是「Telegram API 方法 returned no result」。适配器的错误类在
 *   @chat-adapter/shared 里，不是我们直接声明的依赖：NetworkError、ResourceNotFoundError 的类照基类
 *   throwTelegramApiError 对 500、404 抛出的那一个取到（adapterError）。下载收到的文件（downloadFile）
 *   同样接管：getFile 再 GET 文件，最多 25 MB（基类的 TELEGRAM_FILE_LIMIT），能中止，出错的说法照基类。
 *   依赖 4.43.0 的 telegramFetch、downloadFile 的写法，apiBaseUrl、staticBotToken、resolveBotToken、
 *   throwTelegramApiError、isAbortError，以及 throwTelegramApiError 对 500、404 抛的类，升级前要核对。
 * - 启动（initialize）：getMe、deleteWebhook 在基类的 initialize 之前自己发（见 prepare），由 start 决定没连上时
 *   隔多久再试；响应不是 Bot API 的样子也算没成（见 isStartAnswer）。都成了才交给基类，它不再发请求（longPolling 里关掉 deleteWebhook）。不能让 Chat 再初始化一次：它把失败的
 *   那次结果留着，之后直接给出同一个失败。基类的 initialize 先把名字改回占位的再取身份，取过了就不再取，所以名字由
 *   ensureBotIdentity 补回来。依赖 4.43.0 的 initialize、ensureBotIdentity、resetWebhook，升级前要核对。
 * - 连接状态：记下最近一次拉取更新是否成功（connected）与成功的时间，变了时调 onConnectionChange，
 *   洛璃服务据此报告「离线」。断开期间的拉取不长轮询（timeout 0），恢复后第一次拉取就立即返回、
 *   变回连上；之后照旧长轮询。否则恢复后要等一次长轮询返回（默认 30 秒）才知道连上了。
 * - 确认（记账在 arrivals.ts）：Telegram 收到第一条就返回，紧跟着的另一条要等下一次拉取。所以带回了新消息以后的那次
 *   只等 confirmSeconds：后面有就马上带回来，没有也很快知道。它从头到尾的时限也短（transport.ts 的 confirmMs），
 *   卡住时早点换一条连接；代理慢时短的时限可能一直不够，连着失败 confirmTries 次以后照平时的，直到有一次成功。
 * - 相册收齐了没有，也要确认：轮询（pollingLoop）手上攒着相册时，最后一条收到以后满 1 秒就中止拉取、去处理；拉取
 *   失败了也是先处理相册、再重试。连接卡住、断了时，剩下的几张和评论还没到，就会当成两个相册。所以还有新消息没确认、
 *   又有相册攒着时（见 pull）：它的中止先压着，等这次确认有结果；失败不抛给它，在这里照它的间隔重试。从相册第一条
 *   收到算起最多 albumLimitMs，过了放开，让它处理手上的。停下（disconnect）时的中止马上生效。
 *   依赖 4.43.0 的 pollingLoop：中止以后抛 AbortError 就当拉到了空的，接着处理攒齐的，升级前要核对。
 */
export class LuoliTelegramAdapter extends TelegramAdapter {
  /** 在路上的更新（见 arrivals.ts）：收到时登记，照先后处理，处理完时去掉；bot 也看它 */
  readonly arrivals: Arrivals;
  // 在后台处理的更新（排在攒着的相册后面，见 processInOrder）：停止时等它们处理完
  private readonly detached = new Set<Promise<void>>();
  // 相册的各条原始消息，按「chat id:media_group_id」
  private readonly albums = new Map<string, { raws: TelegramRaw[]; at: number }>();
  // 离线积压是否已全部取回：一次拉取返回的更新少于 limit 条就说明取完了
  private backlogDrained = false;
  // 积压取完以后又拉取了一次：轮询要等上一批处理完才拉下一批，积压里轮询自己等着的已经处理完
  private backlogPassed = false;
  // 积压里还在路上的更新（arrivals 的键）：攒着的相册、在后台处理的，晚于积压取完
  private readonly backlog = new Set<string>();
  private markCaughtUp!: () => void;
  /** 启动后离线积压的更新都处理完时兑现；没有积压时，第一次拉取返回空之后兑现 */
  readonly caughtUp = new Promise<void>((resolve) => (this.markCaughtUp = resolve));
  // 最近一次拉取更新是否成功，以及最近一次成功的时间
  private polled = false;
  private polledAt?: Date;
  // 最近一次成功以后连着失败了几次
  private failedPolls = 0;
  // 停下（disconnect）时中止进行中的拉取
  private readonly stopping = new AbortController();

  /** connected 变了（连上、断开）时调用；抛错不影响轮询 */
  onConnectionChange?: (connected: boolean) => void;

  /**
   * 收到一批更新时调用，在处理它们之前，照收到的先后，每条只经过一次（处理失败重试的不再来）。含基类不处理的
   * 种类（如 my_chat_member）。抛错只记日志，这一批照常处理
   */
  onUpdates?: (updates: readonly TelegramUpdate[]) => void;

  /** 有人点了按钮。须马上返回、不抛错；每次点击都要由它应答（answerCallback），不然对方的按钮一直转圈 */
  onCallbackQuery?: (query: TelegramCallbackQuery) => void;

  /**
   * 连得上 Telegram：最近一次拉取更新（getUpdates）成功。拉取失败（网络不通、token 失效等）时为 false，
   * 下一次成功时恢复；被中止的拉取（等相册攒齐、退出）不算。还没拉取过时为 false
   */
  get connected(): boolean {
    return this.polled;
  }

  /** 最近一次拉取更新成功的时间；还没成功过时没有 */
  get lastPolledAt(): Date | undefined {
    return this.polledAt;
  }

  private setPolled(polled: boolean): void {
    if (polled) this.polledAt = new Date();
    if (polled === this.polled) return;
    this.polled = polled;
    try {
      this.onConnectionChange?.(polled);
    } catch {
      // 通知出错不影响轮询
    }
  }

  /** 到 Telegram 的请求走的连接池（见 transport.ts） */
  readonly transport: TelegramTransport;

  private readonly start: StartTelegram;
  // 启动的请求进行中时：中止它们的信号
  private startSignal?: AbortSignal;
  // getMe 拿到的用户名（见文件开头）
  private knownName?: string;
  /** bot 自己的显示名；getMe 成功过才有 */
  botName?: string;

  /**
   * arrivals：在路上的更新的账（默认新建一份，上限是 arrivalLimitMs）；transport：到 Telegram 的连接池
   * （默认新建一份，时限照默认）；start：启动时的请求怎么试（默认只试一次）
   */
  constructor(
    config: TelegramAdapterConfig,
    {
      arrivals,
      transport,
      start = (attempt) => attempt(),
    }: { arrivals?: Arrivals; transport?: TelegramTransport; start?: StartTelegram } = {},
  ) {
    super({ ...config, longPolling: { ...config.longPolling, deleteWebhook: false } });
    this.start = start;
    // 基类把它声明成字面量 true，只能在构造后改写
    (this as { persistThreadHistory: boolean }).persistThreadHistory = false;
    this.arrivals = arrivals ?? createArrivals();
    this.transport = transport ?? createTelegramTransport();
    this.arrivals.onLeave(({ key }) => {
      if (this.backlog.delete(key)) this.checkCaughtUp();
    });
  }

  /** 启动：两个请求都成了才开始轮询 */
  override async initialize(chat: ChatInstance): Promise<void> {
    await this.start((signal) => this.prepare(signal));
    await super.initialize(chat);
  }

  /** 启动时的两个请求试一次：先 getMe，成了再 deleteWebhook；取到过身份的不再 getMe */
  private async prepare(signal?: AbortSignal): Promise<void> {
    this.startSignal = signal;
    try {
      await this.ensureBotIdentity();
      await this.resetWebhook();
    } finally {
      this.startSignal = undefined;
    }
  }

  protected override async ensureBotIdentity(): Promise<void> {
    const known = this.botUserId !== undefined;
    await super.ensureBotIdentity();
    if (known) this._userName = this.knownName ?? this._userName;
    else this.knownName = this._userName;
  }

  /** 积压都处理完了：兑现 caughtUp（重复调用不要紧） */
  private checkCaughtUp(): void {
    if (this.backlogPassed && this.backlog.size === 0) this.markCaughtUp();
  }

  /** 登记拉取成功收到的这一批更新（照收到的先后），返回各自在账里的键 */
  private receive(updates: TelegramUpdate[]): string[] {
    const arrivals = updates.flatMap((update) => arrivalOf(update) ?? []);
    for (const { key, info, part } of arrivals) this.arrivals.receive(key, info, part);
    this.arrivals.pullSucceeded(arrivals.map(({ info }) => info));
    try {
      this.onUpdates?.(updates);
    } catch (error) {
      this.logger.warn('Telegram update observer failed', { error: String(error) });
    }
    return arrivals.map(({ key }) => key);
  }

  protected override async telegramFetch<TResult>(
    method: string,
    payload?: Record<string, unknown> | FormData,
    request?: { signal?: AbortSignal },
  ): Promise<TResult> {
    if (method !== 'getUpdates' || payload instanceof FormData) {
      const body: TelegramBody =
        payload instanceof FormData
          ? encodeMultipart(await formParts(payload))
          : { kind: 'json', text: JSON.stringify(payload ?? {}) };
      if (!startMethods.has(method)) {
        return this.call<TResult>(method, body, { kind: 'plain' }, request?.signal);
      }
      const signal = request?.signal ?? this.startSignal;
      const result = await this.call<TResult>(method, body, { kind: 'start' }, signal);
      if (method === 'getMe') this.botName = displayName(result as TelegramUser);
      return result;
    }
    return (await this.pull(payload, request?.signal)) as TResult;
  }

  /**
   * 轮询的一次 getUpdates。还有新消息没确认、又有相册攒着时（见文件开头），轮询的中止先压着，失败了在这里重试，都到
   * 相册的上限为止；别的时候就是拉取一次
   */
  private async pull(
    payload: Record<string, unknown> | undefined,
    aborted: AbortSignal | undefined,
  ): Promise<TelegramUpdate[]> {
    const holdMs = this.arrivals.unconfirmed ? this.arrivals.collectingFor() : undefined;
    if (!holdMs) return this.fetchUpdates(payload, aborted);
    const released = new AbortController();
    let over = false;
    const timer = setTimeout(() => {
      over = true;
      const release = () => released.abort(aborted?.reason);
      if (aborted?.aborted) release();
      else aborted?.addEventListener('abort', release, { once: true });
    }, holdMs);
    const signal = AbortSignal.any([released.signal, this.stopping.signal]);
    try {
      for (;;) {
        try {
          return await this.fetchUpdates(payload, signal);
        } catch (error) {
          if (over || signal.aborted) throw error;
          // 间隔、日志照轮询自己的
          const retryDelayMs = Math.min(1000 * 2 ** (this.failedPolls - 1), 30_000);
          this.logger.warn('Telegram polling request failed', {
            error: String(error),
            retryDelayMs,
            consecutiveFailures: this.failedPolls,
          });
          await sleep(retryDelayMs, undefined, { signal });
        }
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /** 拉取一次，记下连着还是断开；被中止的不算断开 */
  private async fetchUpdates(
    payload: Record<string, unknown> | undefined,
    signal: AbortSignal | undefined,
  ): Promise<TelegramUpdate[]> {
    try {
      const updates = await this.requestUpdates(payload, signal);
      this.failedPolls = 0;
      this.setPolled(true);
      return updates;
    } catch (error) {
      if (!signal?.aborted) {
        this.failedPolls++;
        this.setPolled(false);
      }
      throw error;
    }
  }

  /**
   * 发一次 getUpdates，收到的登记进在路上的账。积压取完之前、断开期间立即返回，带回了新消息以后的那次只等
   * confirmSeconds（见文件开头的「确认」），别的长轮询
   */
  private async requestUpdates(
    payload: Record<string, unknown> | undefined,
    signal: AbortSignal | undefined,
  ): Promise<TelegramUpdate[]> {
    const draining = !this.backlogDrained;
    if (!draining) {
      // 轮询要等上一批都处理完才拉下一批：积压的最后一批里轮询自己等着的这时已经处理完；
      // 攒着的相册、在后台处理的要等它们离开（见构造里的 onLeave）
      this.backlogPassed = true;
      this.checkCaughtUp();
    }
    const confirming = this.arrivals.unconfirmed;
    const longest = Number(payload?.timeout ?? 0);
    // 断开期间（上一次拉取失败）立即返回：成功了就算连上，下一次再长轮询
    const quick = draining || !this.polled;
    const timeout = quick ? 0 : confirming ? Math.min(confirmSeconds, longest) : longest;
    this.arrivals.pullStarted();
    const updates = await this.call<TelegramUpdate[]>(
      'getUpdates',
      { kind: 'json', text: JSON.stringify({ ...payload, timeout }) },
      confirming && this.failedPolls < confirmTries
        ? { kind: 'confirm' }
        : { kind: 'poll', waitSeconds: timeout },
      signal,
    );
    const keys = this.receive(updates);
    if (draining) {
      for (const key of keys) this.backlog.add(key);
      if (updates.length < Number(payload?.limit ?? 100)) this.backlogDrained = true;
    }
    return updates;
  }

  /**
   * 调一个 Bot API 方法（照基类 telegramFetch 的样子，见文件开头），经 transport 的连接池，时限照 kind。
   * 被中止时原样抛出；网络错误、超时、上传停住换成 NetworkError（cause 是原来的错误）
   */
  private async call<TResult>(
    method: string,
    body: TelegramBody,
    kind: RequestKind,
    signal?: AbortSignal,
  ): Promise<TResult> {
    const token = this.staticBotToken ?? (await this.resolveBotToken());
    const url = `${this.apiBaseUrl}/bot${token}/${method}`;
    let response: { status: number; text: string };
    try {
      response = await this.transport.post(url, body, kind, signal);
    } catch (error) {
      if (this.isAbortError(error)) throw error;
      throw this.networkError(`Network error calling Telegram ${method}`, error);
    }
    let data: Parameters<TelegramAdapter['throwTelegramApiError']>[2] & { result?: TResult };
    try {
      data = JSON.parse(response.text) as typeof data;
    } catch {
      // 状态码只进日志（telegram.send_failed 的 cause），不带响应体
      throw this.networkError(
        `Failed to parse Telegram API response for ${method}`,
        new UnparsableResponseError(response.status),
      );
    }
    if (kind.kind === 'start' && !isStartAnswer(method, response.status, data)) {
      throw this.networkError(
        `Unexpected Telegram API response for ${method}`,
        new UnexpectedResponseError(response.status),
      );
    }
    if (!(response.status >= 200 && response.status < 300 && data.ok)) {
      this.throwTelegramApiError(method, response.status, data);
    }
    if (data.result === undefined) {
      throw this.networkError(`Telegram API ${method} returned no result`);
    }
    return data.result;
  }

  /** 适配器的 NetworkError（照基类：适配器名、说明、原来的错误） */
  private networkError(message: string, cause?: unknown): Error {
    return this.adapterError(500, 'telegram', message, cause instanceof Error ? cause : undefined);
  }

  /**
   * 适配器的错误类（@chat-adapter/shared 的，不是我们直接声明的依赖）：基类 throwTelegramApiError 对 500 抛
   * NetworkError、对 404 抛 ResourceNotFoundError，照它抛出的那一个取到类，用 args 新建一个
   */
  private adapterError(status: 404 | 500, ...args: unknown[]): Error {
    let Class = adapterErrorClasses.get(status);
    if (!Class) {
      try {
        super.throwTelegramApiError('', status, { ok: false, error_code: status });
      } catch (error) {
        Class = (error as Error).constructor as AdapterErrorClass;
        adapterErrorClasses.set(status, Class);
      }
    }
    return new Class!(...args);
  }

  /**
   * 登记给 scope 看的指令菜单（Bot API 的 setMyCommands），不分语言。会覆盖之前给它登记的（default 的含在
   * BotFather 里设的）。出错时抛出（错误信息里没有 token）
   */
  async setCommands(
    scope: MenuScope,
    commands: readonly MenuCommand[],
    signal?: AbortSignal,
  ): Promise<void> {
    await this.telegramFetch<boolean>('setMyCommands', { commands, scope }, { signal });
  }

  /** 撤掉给 scope 登记的指令菜单（deleteMyCommands），之后看到的是更宽的那一份；没登记过也算成功。出错时抛出 */
  async deleteCommands(scope: MenuScope, signal?: AbortSignal): Promise<void> {
    await this.telegramFetch<boolean>('deleteMyCommands', { scope }, { signal });
  }

  /**
   * 发一条富文本消息（sendRichMessage）到 threadId 那个聊天（论坛群里连同话题）。replyTo 为被引用
   * 消息的 id，和 postMessage 一样带 allow_sending_without_reply：被引用的消息不在了照样发出，
   * 只是不带引用。服务端不认识这个接口、Telegram 拒收这一条时抛 RichMessageError，别的失败原样抛出
   */
  async postRichMessage(
    threadId: string,
    message: InputRichMessage,
    replyTo?: string,
  ): Promise<number | undefined> {
    // 拼参数时出的错（thread id 不对等）不是发送的失败，不归类
    const thread = this.resolveThreadId(threadId);
    const payload = {
      ...this.buildChatTargetParams(thread),
      rich_message: message,
      reply_parameters: this.buildReplyParameters(replyTo, thread.chatId),
    };
    try {
      const sent = await this.telegramFetch<{ message_id?: number }>('sendRichMessage', payload);
      return messageIdOf(sent);
    } catch (error) {
      const kind = richFailure(error);
      throw kind ? new RichMessageError(kind, error) : error;
    }
  }

  /**
   * 发一条普通消息（sendMessage），文字原样，entities 是格式标记（offset、length 对着这段文字算，
   * UTF-16 码元）。引用的规则同 postRichMessage。linkPreview 为 false 时不带链接预览；buttons 是消息底下的一排按钮。
   * 失败原样抛出（和 postMessage 一样）
   */
  async postTextMessage(
    threadId: string,
    text: string,
    entities: readonly MessageEntity[] | undefined,
    replyTo?: string,
    { linkPreview = true, buttons }: { linkPreview?: boolean; buttons?: readonly Button[] } = {},
  ): Promise<number | undefined> {
    const thread = this.resolveThreadId(threadId);
    const sent = await this.telegramFetch<{ message_id?: number }>('sendMessage', {
      ...this.buildChatTargetParams(thread),
      text,
      entities,
      ...(linkPreview ? {} : { link_preview_options: { is_disabled: true } }),
      ...(buttons
        ? {
            reply_markup: {
              inline_keyboard: [buttons.map(({ text, data }) => ({ text, callback_data: data }))],
            },
          }
        : {}),
      reply_parameters: this.buildReplyParameters(replyTo, thread.chatId),
    });
    return messageIdOf(sent);
  }

  /**
   * 把 bot 发过的一条消息的文字换掉（editMessageText，纯文本；插件经 ctx.telegram 编辑，ADR-0030）。不经过 SDK 的
   * editMessage：它会转 Markdown、截断文字。底下有按钮时一并去掉（不带 reply_markup 就是去掉）
   */
  async editText(chatId: string, messageId: number, text: string): Promise<void> {
    await this.telegramFetch('editMessageText', { chat_id: chatId, message_id: messageId, text });
  }

  /** 删掉一条消息（deleteMessage；插件经 ctx.telegram 删 bot 发过的，ADR-0030） */
  async deleteOwn(chatId: string, messageId: number): Promise<void> {
    await this.telegramFetch('deleteMessage', { chat_id: chatId, message_id: messageId });
  }

  /** 删掉几条消息（deleteMessages，最多 100 条）；找不到的 Telegram 自己跳过 */
  async deleteMessages(chatId: string, messageIds: readonly number[]): Promise<void> {
    await this.telegramFetch('deleteMessages', {
      chat_id: Number(chatId),
      message_ids: messageIds,
    });
  }

  /** 一个聊天此刻的资料（getChat 的 ChatFullInfo，原样） */
  async chatInfo(chatId: string): Promise<unknown> {
    return this.telegramFetch('getChat', { chat_id: Number(chatId) });
  }

  /** 应答一次按钮的点击；text 是弹给点的人看的字，没有时什么都不弹 */
  async answerCallback(queryId: string, text?: string): Promise<void> {
    await this.telegramFetch('answerCallbackQuery', {
      callback_query_id: queryId,
      ...(text === undefined ? {} : { text }),
    });
  }

  /** 一个人此刻在群里的身份（getChatMember 的 ChatMember，原样） */
  async chatMember(chatId: string, userId: string): Promise<unknown> {
    return this.telegramFetch('getChatMember', {
      chat_id: Number(chatId),
      user_id: Number(userId),
    });
  }

  /** 封禁（banChatMember）；until 是到什么时候（Unix 秒），没有时是永久 */
  async banMember(chatId: string, userId: string, until?: number): Promise<void> {
    await this.telegramFetch('banChatMember', {
      chat_id: Number(chatId),
      user_id: Number(userId),
      ...(until === undefined ? {} : { until_date: until }),
    });
  }

  /** 解除封禁（unbanChatMember）。总是带 only_if_banned：不带的话，人还在群里时会被移出去 */
  async unbanMember(chatId: string, userId: string): Promise<void> {
    await this.telegramFetch('unbanChatMember', {
      chat_id: Number(chatId),
      user_id: Number(userId),
      only_if_banned: true,
    });
  }

  /** 限制一个人能发什么（restrictChatMember，只有超级群有）；until 同 banMember */
  async restrictMember(
    chatId: string,
    userId: string,
    permissions: ChatPermissions,
    until?: number,
  ): Promise<void> {
    await this.telegramFetch('restrictChatMember', {
      chat_id: Number(chatId),
      user_id: Number(userId),
      permissions,
      ...(until === undefined ? {} : { until_date: until }),
    });
  }

  /**
   * 发一组文件（ADR-0024；请求的方法、字段、上传的文件见 files.ts 的 fileRequest）到 threadId 那个聊天（论坛群里
   * 连同话题），一律 multipart 上传。replyTo 是被引用消息的 id，带 allow_sending_without_reply。signal 交给
   * 请求：中止时不等上传完，原样抛出中止的错误。Telegram 返回错误（error_code）时抛 FileSendError（rejected，
   * 带状态码），网络错误等拿不到状态码的抛 FileSendError（network）。返回发出的每一条消息的 id（相册有几条）
   */
  async postFiles(
    threadId: string,
    request: FileRequest,
    { replyTo, signal }: { replyTo?: string; signal?: AbortSignal } = {},
  ): Promise<number[]> {
    const thread = this.resolveThreadId(threadId);
    // 聊天和话题照基类写进一个 FormData，再取出来；文件的字节不复制，原样编进 multipart
    const target = new FormData();
    this.appendChatTargetToFormData(target, thread);
    const parts: FormPart[] = [];
    for (const [name, value] of target.entries()) {
      if (typeof value === 'string') parts.push({ name, value });
    }
    for (const [name, value] of Object.entries(request.fields)) parts.push({ name, value });
    const reply = this.buildReplyParameters(replyTo, thread.chatId);
    if (reply) parts.push({ name: 'reply_parameters', value: JSON.stringify(reply) });
    for (const file of request.files) {
      parts.push({
        name: file.field,
        filename: file.filename,
        mediaType: file.mediaType,
        data: file.data,
      });
    }
    try {
      // 上传看进展：停住时以 UploadStalledError 中止（换成 NetworkError），算连不上
      const sent = await this.call<unknown>(
        request.method,
        encodeMultipart(parts),
        { kind: 'upload' },
        signal,
      );
      return [sent].flat().flatMap((message) => messageIdOf(message) ?? []);
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      if (this.isAbortError(error)) throw error;
      const status = error instanceof Error ? errorCodes.get(error) : undefined;
      throw new FileSendError(
        status === undefined ? { kind: 'network' } : { kind: 'rejected', status },
        { cause: error },
      );
    }
  }

  /** 发送的状态（sendChatAction），如发文件时的 upload_document；出错时抛出 */
  async chatAction(threadId: string, action: ChatAction): Promise<void> {
    const thread = this.resolveThreadId(threadId);
    await this.telegramFetch('sendChatAction', { ...this.buildChatTargetParams(thread), action });
  }

  /** Telegram 返回的错误：照基类换成适配器的错误类，另在它身上记下 error_code（发文件时分原因用）和说明（见 refusalOf） */
  protected override throwTelegramApiError(
    method: string,
    status: number,
    data: Parameters<TelegramAdapter['throwTelegramApiError']>[2],
  ): never {
    try {
      return super.throwTelegramApiError(method, status, data);
    } catch (error) {
      if (error instanceof Error) {
        errorCodes.set(error, data.error_code ?? status);
        if (typeof data.description === 'string') descriptions.set(error, data.description);
      }
      throw error;
    }
  }

  /**
   * 按 file_id 下载文件（getFile 再取文件；地址含 token，出错时的消息里只有 file_id）。signal 中止时马上以出错结束。
   * 怎么失败的见 downloadFailure
   */
  async download(fileId: string, signal?: AbortSignal): Promise<Uint8Array> {
    return new Uint8Array(await this.downloadFile(fileId, signal));
  }

  /**
   * 取一个对象的头像（面板用，见 avatars.ts）：群用 getChat 的 photo 的小图（160×160），人用
   * getUserProfilePhotos（limit 1）的第一张里最小的那一档。只问有没有、唯一标识是什么；下载（getFile 再取文件）
   * 由调用方在唯一标识变了时才做。请求走同一个连接池和时限；失败时抛出（错误的说法里没有地址）
   */
  async fetchAvatar(subject: AvatarSubject): Promise<FetchedAvatar> {
    const photo =
      subject.kind === 'group'
        ? chatPhotoOf(await this.telegramFetch<unknown>('getChat', { chat_id: Number(subject.id) }))
        : profilePhotoOf(
            await this.telegramFetch<unknown>('getUserProfilePhotos', {
              user_id: Number(subject.id),
              limit: 1,
            }),
          );
    if (!photo) return { kind: 'none' };
    return {
      kind: 'found',
      key: photo.uniqueId,
      // Telegram 的头像都是 JPEG；文件存储按文件头核对，对不上时存不进去（算这次失败）
      mediaType: 'image/jpeg',
      download: () => this.download(photo.fileId),
    };
  }

  /**
   * 下载收到的文件（照基类，见文件开头）：getFile 拿到路径，再经连接池 GET 文件，整个最多 requestMs，
   * 最多 25 MB。没有路径是 ResourceNotFoundError，下载出错、状态码不对、太大是 NetworkError，说法照基类
   */
  protected override async downloadFile(fileId: string, signal?: AbortSignal): Promise<Buffer> {
    const file = await this.telegramFetch<{ file_path?: string }>(
      'getFile',
      { file_id: fileId },
      { signal },
    );
    if (!file.file_path) {
      const error = this.adapterError(404, 'telegram', 'file', fileId);
      throw failedDownload(error, { reason: 'status', status: 404, retry: false });
    }
    const token = this.staticBotToken ?? (await this.resolveBotToken());
    const url = `${this.apiBaseUrl}/file/bot${token}/${file.file_path}`;
    let result: Awaited<ReturnType<TelegramTransport['get']>>;
    try {
      result = await this.transport.get(url, telegramFileLimit, signal);
    } catch (error) {
      throw this.networkError(`Failed to download Telegram file ${fileId}`, error);
    }
    const { status } = result;
    if (result.tooLarge) {
      const error = this.networkError(`Telegram file ${fileId} exceeds the download limit`);
      throw failedDownload(error, { reason: 'too-large', retry: false });
    }
    if (!result.data) {
      const error = this.networkError(`Failed to download Telegram file ${fileId}: ${status}`);
      // 404 也再试：地址会过期，再试时重新取
      throw failedDownload(error, { reason: 'status', status, retry: true });
    }
    return result.data;
  }

  /**
   * 取走相册里已派发的各条原始消息，按消息 id 排序。raw 是适配器派发的那一条（攒齐的最后一条）；
   * id 比它大的是下一批，留着。没记过时只返回 raw
   */
  takeAlbum(raw: TelegramRaw): TelegramRaw[] {
    const key = albumKey(raw);
    const album = this.albums.get(key);
    const taken = album?.raws.filter((item) => item.message_id <= raw.message_id) ?? [];
    const rest = album?.raws.filter((item) => item.message_id > raw.message_id) ?? [];
    if (rest.length > 0) album!.raws = rest;
    else this.albums.delete(key);
    return taken.length > 0 ? taken.sort((a, b) => a.message_id - b.message_id) : [raw];
  }

  protected override handleCallbackQuery(query: TelegramCallbackQuery): void {
    this.onCallbackQuery?.(query);
  }

  protected override cacheMessage(): void {}

  protected override startTypingForPrivateMessage(): void {}

  protected override processUpdate(
    update: TelegramUpdate,
    options?: WebhookOptions,
  ): Promise<void>[] | void {
    const arrival = arrivalOf(update);
    if (update.message?.media_group_id) {
      this.keepAlbumItem(update.message);
    } else if (update.edited_message?.media_group_id) {
      // 编辑只改那一条，不用攒：去掉 media_group_id，按单条处理
      update = {
        ...update,
        edited_message: { ...update.edited_message, media_group_id: undefined },
      };
    }
    if (!arrival) return super.processUpdate(update, options);
    return this.processInOrder(update, arrival, options);
  }

  /**
   * 照先后处理一条更新：等这个聊天里它前面在路上的都处理完（轮询攒着的相册最多等到上限），再交给基类，
   * 处理完时从账里去掉（相册的各条都处理完才算）。基类派发的 handler 里记录消息、判断触发。
   * 前面有轮询攒着的更新时，交还给轮询的是空的，处理在后台进行（见文件开头：轮询等着它、它等着相册、
   * 相册等着轮询，会互相等死），出错只记日志（轮询不会再重试它）；否则交还给轮询的就是整个处理，
   * 出错时轮询照它的规矩重试
   */
  private processInOrder(
    update: TelegramUpdate,
    { key, part, info }: NonNullable<ReturnType<typeof arrivalOf>>,
    options?: WebhookOptions,
  ): Promise<void>[] {
    // 收到时登记过的不变；没登记过的（如轮询重试的）排在最后
    this.arrivals.receive(key, info, part);
    this.arrivals.begin(key);
    const { wait, afterDeferred } = this.arrivals.turn(key);
    const run = (async () => {
      try {
        await wait;
        await Promise.all(super.processUpdate(update, options) ?? []);
      } finally {
        this.arrivals.settle(key, part);
      }
    })();
    if (!afterDeferred) return [run];
    const tracked = run.catch((error: unknown) => {
      this.logger.warn('Telegram update processing failed', {
        error: String(error),
        updateId: update.update_id,
      });
    });
    this.detached.add(tracked);
    void tracked.finally(() => this.detached.delete(tracked));
    return [];
  }

  /**
   * 停止：轮询停下（等它正在处理的处理完）以后，它攒着、还没交出来的相册不会再交出来，不再等它们；
   * 排在后面、在后台处理的更新照常处理完再返回。chat.shutdown 在这之后才关 Chat SDK 的状态，
   * 前端（bot）也在这之后才关，所以这些更新照常记录，不会在关闭以后写会话
   */
  override async disconnect(): Promise<void> {
    this.stopping.abort();
    await super.disconnect();
    this.arrivals.stopWaiting();
    while (this.detached.size > 0) await Promise.all(this.detached);
    this.arrivals.clear();
  }

  /** 相册的一条：记下原始消息（适配器攒齐后只派发一条），由 takeAlbum 取回 */
  private keepAlbumItem(message: TelegramRaw): void {
    const now = Date.now();
    // 没派发出去的（如处理失败）不一直留着
    for (const [key, album] of this.albums) {
      if (now - album.at > albumTtlMs) this.albums.delete(key);
    }
    const key = albumKey(message);
    const album = this.albums.get(key) ?? { raws: [], at: now };
    album.raws = [...album.raws.filter((raw) => raw.message_id !== message.message_id), message];
    album.at = now;
    this.albums.set(key, album);
  }
}

/**
 * 启动时的请求怎么试：attempt 发一次还没成的（signal 中止进行中的），失败时抛出；它返回了才开始轮询，抛错时启动失败
 */
export type StartTelegram = (attempt: (signal?: AbortSignal) => Promise<void>) => Promise<void>;

/** 启动时的两个请求 */
const startMethods: ReadonlySet<string> = new Set(['getMe', 'deleteWebhook']);

/**
 * 启动时的响应是不是 Bot API 的样子：失败的 ok 是 false、带 error_code；成功的 result 是 bot 的身份（getMe）、true
 * （deleteWebhook）。代理自己回的 JSON 不是：不能当成 Telegram 说 token 不对，也不能把错的身份记下来
 */
function isStartAnswer(method: string, status: number, data: unknown): boolean {
  if (!isRecord(data)) return false;
  if (data.ok === false) return typeof data.error_code === 'number';
  if (data.ok !== true || status < 200 || status >= 300) return false;
  const { result } = data;
  if (method !== 'getMe') return result === true;
  return (
    isRecord(result) &&
    Number.isSafeInteger(result.id) &&
    typeof result.username === 'string' &&
    result.username !== ''
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

const albumTtlMs = 5 * 60_000;

/** 确认的那次拉取等多久（秒） */
const confirmSeconds = 1;
/** 确认连着失败这么多次以后，时限照平时的 */
const confirmTries = 2;

/** 下载收到的文件最多多少字节（同 4.43.0 的 TELEGRAM_FILE_LIMIT） */
const telegramFileLimit = 25 * 1024 * 1024;

type AdapterErrorClass = new (...args: unknown[]) => Error;

/**
 * 响应不是 JSON（比如 Telegram 前面的网关回了 502 的网页）：放在 NetworkError 的 originalError 里，日志的 cause
 * 里看得到状态码。不带响应体
 */
export class UnparsableResponseError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Telegram API response is not JSON (HTTP ${status})`);
    this.name = 'UnparsableResponseError';
    this.status = status;
  }
}

/** 启动时的响应是 JSON，但不是 Bot API 的样子（见 isStartAnswer）：用法同上 */
class UnexpectedResponseError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`not a Telegram API response (HTTP ${status})`);
    this.name = 'UnexpectedResponseError';
    this.status = status;
  }
}

/** 适配器的错误类，按基类 throwTelegramApiError 抛它时的状态码（见 adapterError） */
const adapterErrorClasses = new Map<number, AdapterErrorClass>();

/** Telegram 返回错误时基类抛出的错误 → 那次的 error_code（没有时是 HTTP 状态码） */
const errorCodes = new WeakMap<Error, number>();
/** 同上，那次的 description：基类对 403、404、429 抛的错误里没有它 */
const descriptions = new WeakMap<Error, string>();

/**
 * Telegram 拒绝了一次请求：状态码和它给的说明。没有得到它的答复的（连不上、超时、5xx，说不准执行了没有）是 undefined
 */
export function refusalOf(error: unknown): { status: number; description: string } | undefined {
  if (!(error instanceof Error) || transientFailure(error)?.kind === 'network') return undefined;
  const status = errorCodes.get(error);
  if (status === undefined) return undefined;
  return { status, description: descriptions.get(error) ?? `HTTP ${status}` };
}

/**
 * 下载一个文件失败：超时、连不上、状态码不对、太大；retry 是过一会儿再试可能会好，Telegram 说了要等多久时带上
 * retryAfterMs
 */
export type DownloadFailure = {
  reason: 'timeout' | 'network' | 'status' | 'too-large';
  status?: number;
  retry: boolean;
  retryAfterMs?: number;
};

/** 拿到地址以后（或者没给地址）的失败，另在错误上记下是哪一种 */
const downloadFailures = new WeakMap<Error, DownloadFailure>();

function failedDownload(error: Error, failure: DownloadFailure): Error {
  downloadFailures.set(error, failure);
  return error;
}

/** Telegram 说这个文件取不了：file_id 不对、没有权限、找不到。再试也一样 */
const refusedStatuses: ReadonlySet<number> = new Set([400, 401, 403, 404]);

/** 下载（见 download）是怎么失败的。拿不到状态码的都算连不上 */
export function downloadFailure(error: unknown): DownloadFailure {
  if (!(error instanceof Error)) return { reason: 'network', retry: true };
  const known = downloadFailures.get(error);
  if (known) return known;
  const refused = errorCodes.get(error);
  if (refused !== undefined) {
    const { retryAfterMs } = transientFailure(error) ?? {};
    return {
      reason: 'status',
      status: refused,
      retry: !refusedStatuses.has(refused),
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    };
  }
  // 不是 Telegram 说的（中间的网关回的网页）：状态码只用来记日志
  const { originalError } = error as { originalError?: unknown };
  return originalError instanceof UnparsableResponseError
    ? { reason: 'status', status: originalError.status, retry: true }
    : { reason: 'network', retry: true };
}

/**
 * 一条更新在在路上的账里记成什么（见 arrivals.ts）：消息与编辑才记，按聊天排。相册的各条合成一个
 * （键是聊天和 media_group_id，各条是 part）；别的按 update_id。新消息记下发言人。轮询攒着的
 * （带 media_group_id 的消息与编辑，照 Chat SDK 的 pollingGroup）是 deferred
 */
function arrivalOf(
  update: TelegramUpdate,
): { key: string; part: string; info: ArrivalInfo } | undefined {
  const message = update.message ?? update.edited_message;
  if (!message) return undefined;
  const chatId = String(message.chat.id);
  const part = `update:${update.update_id}`;
  // 发言人和记录消息、认触发者时的同一个 id（代发的群、频道是它的 chat id，见 senderOf）
  const userId = update.message?.from && senderOf(update.message)?.id;
  const deferred = Boolean(message.media_group_id);
  const key = update.message?.media_group_id
    ? `album:${chatId}:${update.message.media_group_id}`
    : part;
  const messageId = update.message?.message_id;
  return { key, part, info: { chatId, userId, messageId, deferred } };
}

/**
 * 发富文本消息失败属于哪一种。基类的 telegramFetch 把 Telegram 的错误换成 @chat-adapter/shared 的
 * 错误类（不是我们直接声明的依赖，按 name 认）：
 * - 404（ResourceNotFoundError），或者 400 系列（ValidationError，message 是 Telegram 的说明）的说明
 *   说的是找不到方法（见 methodNotFound）：服务端不认识这个接口，unsupported；
 * - 其余的 400 系列（ValidationError）和 403（PermissionError）：Telegram 拒收这一条，rejected；
 * - 别的（429 的 AdapterRateLimitError、401 的 AuthenticationError、5xx 与网络错误的 NetworkError）：
 *   undefined，由调用方原样抛出
 */
function richFailure(error: unknown): RichMessageError['kind'] | undefined {
  if (!(error instanceof Error)) return undefined;
  switch (error.name) {
    case 'ResourceNotFoundError':
      return 'unsupported';
    case 'ValidationError':
      return methodNotFound.test(error.message) ? 'unsupported' : 'rejected';
    case 'PermissionError':
      return 'rejected';
    default:
      return undefined;
  }
}

/** Telegram 说 token 不对：401，或者 404（token 的写法不对时，认不出是哪个 bot）。错误类的来历见 richFailure */
export function tokenRefused(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'AuthenticationError' || error.name === 'ResourceNotFoundError')
  );
}

/**
 * 一次请求的失败是不是过一会儿可能会好的（错误类的来历见 richFailure）：429 是 rate-limit，Telegram 没有执行，给了
 * 要等多久时带上；5xx、连不上、超时是 network，说不准执行了没有。别的（400、401、403 等）不是
 */
export function transientFailure(
  error: unknown,
): { kind: 'rate-limit' | 'network'; retryAfterMs?: number } | undefined {
  if (!(error instanceof Error)) return undefined;
  if (error.name === 'NetworkError') return { kind: 'network' };
  if (error.name !== 'AdapterRateLimitError') return undefined;
  const { retryAfter } = error as { retryAfter?: unknown };
  return {
    kind: 'rate-limit',
    ...(typeof retryAfter === 'number' && retryAfter > 0
      ? { retryAfterMs: retryAfter * 1000 }
      : {}),
  };
}

// 服务端说不认识这个方法：「method not found」「METHOD_NOT_FOUND」「method sendRichMessage not
// found」「unknown method」之类，只认出现在说明开头、或者紧跟在一个「Bad Request: 」「Not Found: 」
// 这样的前缀之后的；说明中间碰巧有的（如「Bad Request: payment method not found」）不算。
// 认不出只会被当成拒收（多一次请求、多一行日志），认错了这个 bot 以后就不再发富文本，所以宁可认得窄
const methodNotFound =
  /^(?:[\w ]+:\s*)?(?:method(?:\s+\w+)?[\s_]+not[\s_]+found|unknown[\s_]+method)\b/i;

function albumKey(raw: TelegramRaw): string {
  return `${raw.chat.id}:${raw.media_group_id}`;
}

// SDK 的日志里可能带消息正文的字段，转写时去掉
const contentKeys = new Set(['text', 'messageText', 'content', 'body', 'raw', 'message']);

/**
 * 把 Chat SDK 与适配器的日志转进我们的日志（`chat.info` 等）。debug 级别带消息正文，丢弃；
 * 其余只留第一个参数里的简单字段，错误只留类型与消息
 */
export function sdkLogger(logger: Logger, prefix = 'chat'): ChatLogger {
  const write =
    (level: 'info' | 'warn' | 'error') =>
    (message: string, ...args: unknown[]) => {
      logger[level]({ sdk: prefix, detail: message, ...fieldsOf(args[0]) }, `chat.${level}`);
    };
  return {
    child: (name) => sdkLogger(logger, `${prefix}:${name}`),
    debug: () => {},
    info: write('info'),
    warn: write('warn'),
    error: write('error'),
  };
}

function fieldsOf(arg: unknown): Record<string, unknown> {
  if (arg instanceof Error) return { error: `${arg.name}: ${arg.message}` };
  if (typeof arg !== 'object' || arg === null) return arg === undefined ? {} : { arg: String(arg) };
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(arg)) {
    if (contentKeys.has(key)) continue;
    if (value instanceof Error) fields[key] = `${value.name}: ${value.message}`;
    else if (['string', 'number', 'boolean'].includes(typeof value)) fields[key] = value;
  }
  return fields;
}

/** Bot API 回的 Message 里的 message_id；没有时 undefined */
function messageIdOf(sent: unknown): number | undefined {
  const id = (sent as { message_id?: unknown } | undefined)?.message_id;
  return typeof id === 'number' ? id : undefined;
}
