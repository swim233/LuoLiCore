// 服务层的错误（ADR-0014）：服务层、参数检查、监听的引擎、测试凭据都认它

/**
 * 出错的类别，调用方（引擎）据此决定多久以后再试：
 * unknown 没有这个服务、接口或文档的节；params 参数不对；quota 今天的额度用完了；
 * status 服务回了 2xx 以外的状态（含 3xx：不跟随跳转）；network 网络错误；timeout 超时；
 * aborted 被调用方中止；auth 认证的请求头算不出来；docs 文档读不了
 */
export type ServiceErrorKind =
  'unknown' | 'params' | 'quota' | 'status' | 'network' | 'timeout' | 'aborted' | 'auth' | 'docs';

/** 服务层的错误。说明是给模型看的话，不带凭据和请求的地址 */
export class ServiceError extends Error {
  constructor(
    readonly kind: ServiceErrorKind,
    message: string,
    /** kind 为 status 时：服务回的状态码 */
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ServiceError';
  }
}
