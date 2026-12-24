// 坐标换算。手机和洛璃用的都是 WGS-84，高德用的是 GCJ-02，在国内两者差几百米。换算用公开的近似公式，不请求高德的
// 转换接口

export type Point = { latitude: number; longitude: number };

// 公式用的椭球：长半轴（米）、偏心率的平方
const semiMajorAxis = 6378245;
const eccentricitySquared = 0.006693421622965943;

/**
 * 公式只在国内有效。这里照通用的写法用一个矩形判断，会把邻国的一部分也算进来：那些地方高德本来就查不了，换不换都
 * 没有影响。矩形外面的一定在国外，不用请求高德就知道查不了
 */
export function inChina({ latitude, longitude }: Point): boolean {
  return longitude > 72.004 && longitude < 137.8347 && latitude > 0.8293 && latitude < 55.8271;
}

/** 两种坐标系在这一点相差多少度 */
function offsetAt({ latitude, longitude }: Point): Point {
  const x = longitude - 105;
  const y = latitude - 35;
  const { PI, sin, cos, sqrt, abs } = Math;
  const wave = (value: number, parts: ReadonlyArray<readonly [amount: number, period: number]>) =>
    parts.reduce((sum, [amount, period]) => sum + amount * sin((value * PI) / period), 0) * (2 / 3);
  const shared = wave(x, [
    [20, 1 / 6],
    [20, 1 / 2],
  ]);
  const north =
    -100 +
    2 * x +
    3 * y +
    0.2 * y * y +
    0.1 * x * y +
    0.2 * sqrt(abs(x)) +
    shared +
    wave(y, [
      [20, 1],
      [40, 3],
      [160, 12],
      [320, 30],
    ]);
  const east =
    300 +
    x +
    2 * y +
    0.1 * x * x +
    0.1 * x * y +
    0.1 * sqrt(abs(x)) +
    shared +
    wave(x, [
      [20, 1],
      [40, 3],
      [150, 12],
      [300, 30],
    ]);
  const radians = (latitude * PI) / 180;
  const magic = 1 - eccentricitySquared * sin(radians) ** 2;
  const meridian = (semiMajorAxis * (1 - eccentricitySquared)) / magic ** 1.5;
  const parallel = (semiMajorAxis / sqrt(magic)) * cos(radians);
  return {
    latitude: (north * 180) / (meridian * PI),
    longitude: (east * 180) / (parallel * PI),
  };
}

/** WGS-84 换成高德用的 GCJ-02；国外的原样 */
export function toAmap(point: Point): Point {
  if (!inChina(point)) return point;
  const offset = offsetAt(point);
  return {
    latitude: point.latitude + offset.latitude,
    longitude: point.longitude + offset.longitude,
  };
}

/** 高德的 GCJ-02 换回 WGS-84；国外的原样。公式没有反过来的写法，逐次逼近，三次以后误差远小于 1 米 */
export function fromAmap(point: Point): Point {
  if (!inChina(point)) return point;
  let guess = point;
  for (let round = 0; round < 3; round++) {
    const offset = offsetAt(guess);
    guess = {
      latitude: point.latitude - offset.latitude,
      longitude: point.longitude - offset.longitude,
    };
  }
  return guess;
}
