const PATH = {
  think: 'M12 4c.6 4.7 3.3 7.4 8 8-4.7.6-7.4 3.3-8 8-.6-4.7-3.3-7.4-8-8 4.7-.6 7.4-3.3 8-8z',
  tool: 'M5 12h13M12.5 6.5 18 12l-5.5 5.5',
};
/** 一步的图标：想事情是四角星，调工具是箭头 */
export const StepIcon = ({ kind }: { kind: keyof typeof PATH }) => (
  <svg className="now-i" viewBox="0 0 24 24" aria-hidden="true">
    <path d={PATH[kind]} />
  </svg>
);
