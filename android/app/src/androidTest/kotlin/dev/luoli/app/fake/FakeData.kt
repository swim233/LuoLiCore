package dev.luoli.app.fake

import dev.luoli.data.Ending
import dev.luoli.data.FailedFile
import dev.luoli.data.Kind
import dev.luoli.data.Param
import dev.luoli.data.RemoteImage
import dev.luoli.data.SentFile
import dev.luoli.data.SentFiles
import dev.luoli.data.Step
import dev.luoli.data.ToolDetail
import dev.luoli.data.ToolResult
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds

/* 开发时用的会话，照样图编的。人名、群名、地名都是编的。时刻固定在 2026-12-23（星期三）16:48。 */

internal class FakeConversation(
    val id: String, val kind: Kind, val title: String, val avatar: String? = null,
    /** 几天前 */
    val daysAgo: Int = 0,
    val lines: List<FakeLine>,
    /** 看到第几句了；没写就是全看过 */
    val read: Int = lines.size,
)

internal sealed interface FakeLine { val time: String }
/** [picture] 是空串时，图片在核心服务那边已经丢了 */
internal class Says(val who: String?, override val time: String, val text: String, val picture: String? = null, val quotes: List<FakeQuote> = emptyList()) : FakeLine
/** [at] 是几天前的几点，只有转发时有 */
internal class FakeQuote(val who: String, val text: String? = null, val at: Pair<Int, String>? = null)
internal class Replies(override val time: String, val text: String, val steps: List<Step> = emptyList(), val ending: Ending = Ending.DONE, val sent: List<SentFiles> = emptyList()) : FakeLine
internal class Event(override val time: String, val text: String) : FakeLine

private const val ME = "我"
private fun asset(name: String) = "file:///android_asset/fake/$name.webp"
internal fun picture(name: String) = if (name.isEmpty()) RemoteImage("", null, null) else RemoteImage(asset("pic_$name"), 928, 696)
private fun me(time: String, text: String, picture: String? = null) = Says(ME, time, text, picture)
private fun think(seconds: Int, text: String = "") = Step.Thinking(text, seconds.seconds)
private fun tool(title: String, summary: String, took: Double, detail: ToolDetail = ToolDetail(result = ToolResult("", 0, false))) = Step.Tool(title, summary, took.seconds, true, null, summary, detail)
/** 点开看到的。[chars] 是原来有多长，比 [text] 长就是截过的 */
private fun detail(vararg params: Pair<String, String>, text: String = "", chars: Int = text.length, told: Boolean = false, images: List<RemoteImage> = emptyList()) =
    ToolDetail(params.map { (key, value) -> Param(key, value) }, told, ToolResult(text, chars, chars > text.length), images)

private val PAGES = List(12) { i ->
    val name = listOf("望潮角灯塔开放时间", "东堤路北侧台阶维修公告", "望潮镇一日游路线", "塔顶观景台须知")[i % 4]
    "${i + 1}. $name\nhttps://example.com/wangchao/lighthouse/opening-hours-and-last-entry?season=winter&page=${i + 1}\n冬季 9:00 开放，17:00 停止入场，17:30 清场。遇大风临时关闭塔顶，以现场公告为准。"
}.joinToString("\n\n")
private val WEATHER = """
    {
      "place": "东门湖边",
      "hours": [
        {
          "at": "08:00",
          "sky": "多云",
          "rain": 0.1
        },
        {
          "at": "11:00",
          "sky": "小雨",
          "rain": 0.7
        }
      ],
      "wind": "东北风 2 级",
      "alerts": []
    }
""".trimIndent()
private val TIMEOUT = """
    查询超时：等了 30 秒没有回应
    第 1 次：连接 tasks.example.com:443 超时
    第 2 次：连接 tasks.example.com:443 超时
    第 3 次：对方关闭了连接
    请稍后再试，或检查任务服务是否在运行。
""".trimIndent()

internal val RETRY_CODE = """
    ```ts
    // 出错时等一会儿再试，每次多等一倍
    export async function retry<T>(
      run: () => Promise<T>,
      times = 3,
    ): Promise<T> {
      for (let i = 0; ; i++) {
        try {
          return await run();
        } catch (error) {
          if (i + 1 >= times) throw error;
          await sleep(500 * 2 ** i);
        }
      }
    }
    ```
""".trimIndent()

private val POOL = listOf(
    "收到", "所以是周五还是周六", "群文件里有", "哪个群文件", "第三个文件夹", "我怎么看不到", "刷新一下", "好了好了", "集合点改到北门了吗",
    "改了，通知在上面", "往上翻翻", "翻不动了哈哈", "今天还要签到吗", "要的，上周就签了", "救命", "有人一起去搬桌子吗", "靠窗还有两个位置", "来了",
    "价签有没有要求", "价签用群里那个模板，正文小四，行距 1.5 倍，编号和价格都要写", "懂了谢谢", "不客气",
)
private val FOLK = listOf("周周", "一只橘子", "老陈", "大刘", "阿树", "小满", "骑士")

private fun market() = List(134) { i ->
    val minute = 8 * 60 + 30 + i * 494 / 134
    if (i == 133) Says("周周", "16:44", "所以摊位费是交现金还是转账")
    else Says(FOLK[(i * 5 + (i shr 2)) % 7], "%d:%02d".format(minute / 60, minute % 60), POOL[i * 7 % POOL.size])
}

private fun short(kind: Kind, title: String, who: String, text: String, hers: Boolean): List<FakeLine> = when {
    kind == Kind.WEB || kind == Kind.CLI -> listOf(me("20:14", title), Replies("20:15", text, listOf(think(2))))
    hers -> listOf(Says(who, "20:14", "@洛璃 投票结果出来了吗"), Replies("20:15", text, listOf(think(2))))
    else -> listOf(Says(who, "20:14", text))
}

internal const val POCKET = "pocket"

internal fun fakeConversations() = listOf(
    FakeConversation(
        POCKET, Kind.WEB, "随身",
        lines = listOf(
            me("16:22", "刚走到这，还能上去吗", "sea"),
            Replies(
                "16:23",
                "能，但要快：**17:00 停止入场**，从你那里走过去大约八分钟。\n\n1. 走北侧的台阶，南侧这个月在修。\n2. 塔顶风大，帽子先收好。\n3. 下来沿着堤往西走，今天日落在 17:04，正好在海面上。",
                listOf(
                    think(4, "图里是一座白色的灯塔，用户在东堤路。先查开放时间，再看今天的日落。"),
                    tool(
                        "在线搜索", "望潮角灯塔 开放时间", 2.1,
                        detail("query" to "望潮角灯塔 开放时间", "count" to "12", "site" to """["example.com","wangchao.example.org"]""", "note" to "只要今年冬季的，去掉转载的和旅行社的广告；台阶维修、临时关闭的公告也要", text = PAGES, chars = 23_456),
                    ),
                    tool("抓取网页", "望潮镇旅游公告", 1.3, detail("url" to "https://example.com/wangchao/notice", text = "南侧台阶十二月维修，请走北侧。")),
                ),
            ),
            me("16:29", "好！看完想吃碗面，然后你提醒我买明天的船票"),
            Replies(
                "16:31", "往回走四百米，巷口有一家**老堤面馆**，开到九点，虾仁面点的人最多。\n\n好，到民宿时提醒你买明天的船票。",
                listOf(
                    think(2, "先找附近的面馆，再建一个到民宿时触发的任务。"),
                    tool("在线搜索", "东堤路 面馆", 1.8), tool("创建任务", "到达「民宿」时提醒买船票", 0.1),
                ),
            ),
        ),
    ),
    FakeConversation(
        "ride", Kind.GROUP, "周末骑行", "ride", read = 4,
        lines = listOf(
            Says("老陈", "16:20", "明天到底去不去，给个准话"),
            Says("阿柠", "16:21", "去！但是我怕下雨"),
            Says("阿柠", "16:21", "@洛璃 明天上午湖边下雨吗"),
            Replies("16:22", "上午多云，**11 点以后**有小雨，风不大。想骑完一圈的话，八点出发、十点半往回走刚好。", listOf(think(2), tool("调用服务", "天气 逐小时预报", 0.6, detail("service" to "天气", "days" to "1", text = WEATHER, chars = WEATHER.length)))),
            Says("老陈", "16:30", "八点？？我周末的八点是半夜"),
            Says("大刘", "16:31", "笑死"),
            Says("大刘", "16:31", "我带打气筒，谁带补胎的"),
            Says("小满", "16:33", "我有，上次买的还没拆"),
            Says("阿柠", "16:35", "路线还是从东门出去，沿湖走到水闸，再从老桥回来，大概二十六公里，中间在水闸那边的小店歇一次"),
            Says("老陈", "16:38", "行吧，二十六公里可以"),
            Says("老陈", "16:38", "谁叫我起床"),
            Says("小满", "16:40", "让洛璃叫你"),
            Says("大刘", "16:41", "哈哈哈哈哈哈"),
            Says("老陈", "16:43", "也不是不行"),
            Says("阿柠", "16:45", "水带够，店里卖得贵"),
            Says("阿柠", "16:46", "那就定八点，东门集合"),
        ),
    ),
    FakeConversation("market", Kind.GROUP, "周末市集摊主通知与闲聊（请勿刷屏）", read = 6, lines = market()),
    FakeConversation(
        "regex", Kind.GROUP, "正则互助小组",
        lines = listOf(
            Says("周周", "15:58", "有没有人写过匹配四位数字的，我这个五位的也能过"),
            Says("一只橘子", "16:01", "我也是，是不是少一个符号\n^\\d{4}"),
            Says("周周", "16:03", "@洛璃 帮看看"),
            Replies(
                "16:05",
                "结尾少了一个 `\$`，补上就对了。\n\n`^\\d{4}` 只管开头四位，后面还有没有字它不看，所以 `12345` 也能过。写成 `^\\d{4}\$`，就只认正好四位的。",
                listOf(think(6)),
            ),
        ),
    ),
    FakeConversation(
        "retry", Kind.WEB, "给脚本加上重试",
        lines = listOf(
            me("14:18", "帮我写一个重试的函数，出错了等一会儿再试，每次多等一倍"),
            Replies(
                "14:20", "写好了，默认试三次，分别等 0.5 秒、1 秒。\n\n$RETRY_CODE\n\n- 只有抛错才会重试，返回空值不算。\n- 超过次数以后把最后一次的错误原样抛出，不会吞掉。",
                listOf(think(3, "用泛型保留返回值的类型，等待时间按 2 的次方增长。")),
            ),
        ),
    ),
    FakeConversation(
        "xiaoman", Kind.PRIVATE, "小满", read = 2,
        lines = listOf(
            Says("小满", "11:40", "帮我把这段话改得客气一点：明天的会我不去了，你们自己开"),
            Replies("11:41", "可以这样写：\n\n「明天的会我临时有事，没办法参加，麻烦你们先讨论，有需要我补充的随时发我。」", listOf(think(2))),
            Says("小满", "11:52", "谢啦，帮大忙了"),
        ),
    ),
    FakeConversation(
        "cat", Kind.GROUP, "猫片交流处", "cat", read = 1,
        lines = listOf(
            Says("一只橘子", "10:12", "今天的猫呢"),
            Says("老陈", "10:30", "来了"),
            Says("老陈", "10:31", "它又把花盆推下去了", "cat"),
            Says("一只橘子", "10:31", "这个月第几个了"),
        ),
    ),
    FakeConversation(
        "report", Kind.WEB, "每天早上的安排",
        lines = listOf(
            Event("08:00", "任务触发 · 每天 08:00 说说今天的安排"),
            Replies("08:00", "今天只有一件事：**下午三点**把相机还给老陈。", listOf(think(1), tool("查询任务", "今天", 0.1))),
            me("08:06", "顺便把这周的也列一下"),
            Replies("08:07", "这周还剩两件：\n\n- 周四取快递", listOf(think(2)), Ending.ABORTED),
            me("08:09", "刚才不小心点了中止，继续"),
            Replies("08:10", "这周还剩", listOf(think(1), Step.Tool("查询任务", "本周", 0.4.seconds, false, TIMEOUT.lines().first(), "week", ToolDetail(listOf(Param("range", "本周"), Param("done", "false")), reason = TIMEOUT))), Ending.FAILED),
        ),
    ),
    FakeConversation("trip", Kind.WEB, "两天的海边行程", daysAgo = 1,
        lines = listOf(
            me("19:40", "两天的海边行程，写成文件发我"),
            Replies(
                "19:42", "写好了，第一天沿堤往西走，第二天上塔。", listOf(think(5), tool("发送文本文件", "海边行程.md", 0.2)),
                sent = listOf(SentFiles(listOf(SentFile("海边行程.md", "3 KB", true)), "出发前再核对一次船票的时间，班次每月会改。", emptyList())),
            ),
            me("19:50", "塔的开放时间表和海图也要"),
            // 一句话没说，只发了文件；有一个没发出去。
            Replies(
                "19:51", "", listOf(tool("发送文件", "2 个网址", 2.4)),
                sent = listOf(
                    SentFiles(
                        listOf(SentFile("望潮角灯塔-冬季开放时间与停止入场时间一览表.pdf", "220 KB", true)), null,
                        listOf(FailedFile("https://example.com/charts/wangchao-harbour-large.zip", "文件超过 50 MB")),
                    ),
                ),
            ),
            me("20:14", "第二天要不要去码头"),
            Replies(
                "20:15", "第二天可以不去码头，把时间留给灯塔。",
                listOf(
                    think(2),
                    tool("查看地图", "灯塔 到 码头", 0.9, detail("from" to "望潮角灯塔", "to" to "望潮镇码头", text = "步行约 25 分钟，沿堤一直往东。", images = listOf(picture("sea"), picture("cat"), picture(""))) ),
                    tool("截取网页", "https://example.com/ferry", 1.6, detail("url" to "https://example.com/ferry", told = true, images = listOf(picture("cat")))),
                ),
            ),
        ),
    ),
    FakeConversation("bill", Kind.CLI, "整理上个月的账单数据", daysAgo = 1, lines = short(Kind.CLI, "整理上个月的账单数据", ME, "只比了两个月，结论要保守一点。", true)),
    FakeConversation("ball", Kind.GROUP, "周二羽毛球", daysAgo = 1, lines = short(Kind.GROUP, "", "大刘", "谁最后走的，灯没关", false)),
    FakeConversation("film", Kind.GROUP, "周五放映", "film", daysAgo = 2,
        lines = listOf(
            Says("大刘", "19:30", "本周五晚八点加映《晴天的海》，票价不变，座位先到先得", quotes = listOf(FakeQuote("海风影院", at = 22 to "10:00"))),
            Says("小满", "19:32", "想看", quotes = listOf(FakeQuote("大刘", "本周五晚八点加映《晴天的海》，票价不变，座位先到先得"))),
            Says("小满", "19:33", "上次的海报", picture = ""),
            Says("大刘", "19:40", "@洛璃 投个票，今晚八点截止"),
            Replies("19:41", "投票开始了，回复片名就行。", listOf(think(2))),
            Says("小满", "19:45", "《晴天的海》", quotes = listOf(FakeQuote("洛璃", "投票开始了，回复片名就行。"))),
            Says("大刘", "19:46", "同上", picture = "sea", quotes = listOf(FakeQuote("洛璃", "投票开始了，回复片名就行。"))),
            Says("阿树", "19:50", "好"),
            Says("Leo", "19:51", "+1"),
            Replies("19:51", "现在是四票。"),
            Says("阿树", "19:55", "上次那场坐在最后一排，字幕被前面的人挡住了一半，这回我早点去，顺便帮你们占三个靠中间的位置"),
            Says("阿树", "19:55", "几个人去"),
            Says("小满", "20:01", "", picture = "cat"),
            Replies(
                "20:15", "投票结束，这周放《晴天的海》", listOf(think(2), tool("发送文件", "1 个网址", 1.2)),
                sent = listOf(SentFiles(listOf(SentFile("海报.png", "1.8 MB", false)), null, emptyList())),
            ),
        ),
    ),
    FakeConversation("zhou", Kind.PRIVATE, "周周", daysAgo = 2, lines = short(Kind.PRIVATE, "", "周周", "好的，我回头试试", false)),
    FakeConversation("ticket", Kind.WEB, "抢票页面有变化时告诉我", daysAgo = 3, lines = short(Kind.WEB, "抢票页面有变化时告诉我", ME, "有变化时在这里告诉你，每十分钟看一次。", true)),
    FakeConversation("bikes", Kind.GROUP, "二手自行车和配件", "town", daysAgo = 3, lines = short(Kind.GROUP, "", "骑士", "九成新，可小刀", false)),
    FakeConversation("error", Kind.CLI, "查一下昨晚的报错", daysAgo = 4, lines = short(Kind.CLI, "查一下昨晚的报错", ME, "是磁盘满了，不是程序的问题。", true)),
    FakeConversation("menu", Kind.WEB, "一个人吃的三天菜单", daysAgo = 9,
        lines = short(Kind.WEB, "一个人吃的三天菜单", ME, "第三天把剩下的番茄做成汤底。", true) + listOf(
            me("20:20", "发我一份文件"),
            // 最后一条只有文件，看列表的预览。
            Replies("20:21", "", listOf(tool("发送文本文件", "三天菜单.md", 0.1)), sent = listOf(SentFiles(listOf(SentFile("三天菜单.md", "2 KB", true)), null, emptyList()))),
        ),
    ),
)

/** 她依次这样回 */
internal class Script(val think: Int, val note: String, val tools: List<Use>, val text: String)
internal class Use(val title: String, val about: String, val time: Duration, val detail: ToolDetail)

internal val SCRIPTS = listOf(
    Script(
        3, "用户问明天的天气和船票，先查天气，再给建议。",
        listOf(
            Use("调用服务", "天气 逐小时预报", 0.7.seconds, detail("service" to "天气", text = WEATHER)),
            Use("在线搜索", "望潮镇 船票 班次", 1.5.seconds, detail("query" to "望潮镇 船票 班次", "count" to "12", text = PAGES, chars = 23_456)),
        ),
        "明天上午多云，**下午三点以后**有小雨，风会变大。\n\n船票建议买上午那班：\n\n1. 09:20 出发，到岸 10:05，票最多。\n2. 11:00 出发，中午人多，要早点去排队。\n\n下午的两班遇上大风可能停航，不建议。",
    ),
    Script(1, "", emptyList(), "记下了。你先去看日落，别的事我记着。"),
    Script(2, "", listOf(Use("抓取网页", "老堤面馆 营业时间", 1.1.seconds, detail("url" to "https://example.com/noodles", text = "营业到 21:00，收现金和扫码。"))), "营业到 21:00，现在过去不用排队。店里只收现金和扫码，**没有刷卡机**。"),
)
