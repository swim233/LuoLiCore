/** 这一下真的落在自己里面。菜单、下拉、确认框挂在 body 下，React 仍把它们收到的点击往上传给写着它们的外框：
    「点空处就怎样」的外框要先问这一句，不然点到选项左右的空边也算点了自己 */
export const landedIn = (e: { currentTarget: Element; target: EventTarget }) =>
  e.currentTarget.contains(e.target as Node);
