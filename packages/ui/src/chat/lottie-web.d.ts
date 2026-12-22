/* lottie-web 的 canvas 精简版没有自带类型声明（只用这一个入口：不执行表达式，面板的安全策略下能播） */
declare module 'lottie-web/build/player/lottie_light_canvas.min.js' {
  const lottie: import('lottie-web').LottiePlayer;
  export default lottie;
}
