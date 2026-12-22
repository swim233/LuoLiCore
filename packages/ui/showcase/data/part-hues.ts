/* 面板六个部件的颜色（部件的光面、窗口的强调色都从这里来）。展示页不引面板的代码，这是面板里各部件定的颜色的一份拷贝，
   面板换色要跟着改；展示页里别处用到部件色，都从这里取，不各写一份 */
export const PART_HUES = {
  sessions: '#6fb6ff',
  now: '#9fb0ff',
  settings: '#b4bfe6',
  tasks: '#f29fd0',
  stats: '#5eead4',
  conversation: '#a78bfa',
} as const;
