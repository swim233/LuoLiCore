# 监听任务的写法

监听任务由引擎按固定的间隔执行一个服务接口的请求，符合触发规则时触发、通知你。未触发时你不会收到任何消息。

适用：有人要求「某地有新的预警就说一声」「某某更新了告诉我」「快下雨的时候提醒我」「降到 10 度以下告诉我」，且有服务的接口能查到这件事。

不适用：只查一次的，直接用 call_service；到某个时刻做一件事的，创建定时任务。

## 先选触发规则

触发规则（trigger）有两种。选错时任务照常执行，但不会按对方的要求触发。

- new（出现新条目时触发）：要通知的是「来了一条新的」。接口返回一个列表，每个条目有自己的编号，发布后内容基本不变，如预警、文章、新版本。引擎按 key 判断新旧，where 仅在条目首次出现时判断一次。
- match（条件成立时触发）：要通知的是「情况变成了这样」。数据随时间变化，如天气预报、实时天气、价格、数量。引擎每次执行都用最新的数据重新判断 where，由不成立变为成立时触发一次。

反例：用 new 监听逐小时预报，以每个时段的时刻作 key。每个时段仅在首次进入预报范围时判断一次；之后预报由多云改为有雨，该时段的编号已出现过，不会触发。此类需求一律用 match。

## 步骤

1. 用 read_docs 读取该服务的文档，确定要监听的接口，了解它的参数和返回的字段。
2. 参数需要预先查询时（如把地名查成经纬度），先用 call_service 查好，填入描述。之后每次执行都使用这组参数。
3. 不确定返回数据的结构时，先用 call_service 调用一次该接口，确认条目在哪一层、各字段的名字，再填写 items 和其他路径。
4. 写好描述后用 try_monitor 测试。引擎会按描述实际执行一次请求，返回获取到的条目数、每个条目有哪些字段、哪些条目符合条件；trigger 为 match 时还会说明条件当前是否成立。结果的第一行提到警告时，先处理警告。有问题就修改后重新测试。
5. 用 create_task 创建任务：kind 填 monitor，monitor 填这份描述，action 填触发时要做什么。创建时引擎会按描述再执行一次请求，失败则不创建。
6. 直接创建，无需事先询问。创建后告诉对方：监听对象、监听间隔、什么情况下会通知。对方的要求中此任务做不到的部分，如实告诉对方。

## 描述的字段

{{fields}}

## 字段的路径

items、key、title、show 以及 where 里的 field，填的都是「路径」：各层的字段名用点连接，如 `messageType.code`。

- items 的路径从返回数据的最外层算起；返回数据本身就是列表时填空字符串。
- key、title、show、field 的路径从每个条目的内部算起。
- trigger 为 match 时，items 可以指向单个对象（返回数据本身就是一个对象时填空字符串），如实时天气的返回；此时视为仅有一个条目，title、show、field 的路径从该对象的内部算起。

## 监听范围（where）

- trigger 为 new：未填写 where 时，所有新条目都会触发；填写后，仅符合条件的新条目才触发。
- trigger 为 match：where 必填。每次执行获取到的条目中有一条符合，即为条件成立；没有条目时为不成立。

单个条件写作 `{ "field": 路径, "op": 比较方式, "value": 值 }`。比较方式有：

{{ops}}

contains 按文本片段匹配，不区分是否为完整的词：匹配「AI」时也会匹配到 email、maintain。需要精确匹配时，在 action 里写明触发后再自行筛选一遍。

多个条件用 all（全部满足）或 any（满足任意一个）组合，可以嵌套：

```
{ "all": [ 条件, 条件, { "any": [ 条件, 条件 ] } ] }
```

## new 的触发规则

- 创建时已存在的条目不算新条目，不会触发。
- 之后出现新条目（key 未出现过）且符合 where 时，引擎把它们合并成一条 `<event type="monitor">` 写入此会话，其中有 action 和每个条目的 show 字段。一次新条目较多时只写前几条的内容，其余仅列标题（条数见下文「上限」）；未写出内容的条目用 read_feed 查看。
- 条目的内容变化不算新条目，条目消失也不处理。
- where 仅在条目首次出现时判断一次：当时不符合的，之后内容变化（如得分、评论数上涨）也不会再触发。因此不要用随时间变化的字段作条件；此类需求改用 match。

## match 的触发规则

- 引擎记录条件当前是否成立。由不成立变为成立时触发一次，写入一条 `<event type="monitor">`，其中有 action 和符合的条目的 show 字段；持续成立期间不再触发；变为不成立后重新待命，再次成立时再触发。
- 条件不再成立时不会通知。
- 创建时条件已成立的，此次不触发：create_task 的结果会列出符合的条目，由你直接告诉对方；之后须先变为不成立，再次成立时才触发。
- rearm_minutes：条件时有时无时填写（阵雨停了又下、数值在门槛上下波动）。填写后，条件须连续不成立满此分钟数才重新待命；不足此时长又成立的视为同一轮，不触发。是否已满，在一次执行后条件仍不成立时判断；取值宜为 interval_minutes 的整数倍。
- 列表按整体判断：有条目符合即为成立，不区分是哪一条。请求的范围越大，越容易连成一片：前一场雨还在预报范围内时，后一场进入范围不会再次触发。范围取够用的最小值。
- 执行失败的那一次不改变条件的状态。
- 此类任务不保存条目，read_feed 对它不可用。触发时的内容在事件里；当前的数据用 call_service 获取。

## 处理方式（mode）

- reply：事件触发你回复一次，照 action 去做。
- record：仅写入会话，不触发回复。下次有人找你时你能看到它。
- decide：事件触发你回复一次，由你判断是否值得告知。值得时照 action 去做；不值得时仅回复 `{{marker}}`，此次回复不会发出，也不会保留在会话中。适用于「要紧的再说」「你看着办」这类需要判断的要求，判断标准写进 action，标记无需写进 action。

## 上限

{{limits}}

## 示例

监听上海的天气预警（来了一条新的，用 new），新发布的和更新的都通知，取消的不通知：

```
{
  "service": "qweather",
  "endpoint": "weather_alert",
  "params": { "latitude": 31.23, "longitude": 121.47, "localTime": true },
  "interval_minutes": 10,
  "items": "alerts",
  "key": "id",
  "where": { "field": "messageType.code", "op": "in", "value": ["alert", "update"] },
  "title": "headline",
  "show": ["headline", "description", "senderName", "severity", "expireTime", "instruction"],
  "mode": "reply"
}
```

action 可以写「上海（31.23, 121.47）有新的天气预警时告诉小明：是什么预警、谁发布的、到什么时候」。通知对象按实际情况写：要求监听的人，或者群里的所有人。地名要写进 action，之后查看此任务的人才知道监听的是哪里。

仅需橙色和红色预警时，把 where 改为：

```
{ "all": [
  { "field": "messageType.code", "op": "in", "value": ["alert", "update"] },
  { "field": "color.code", "op": "in", "value": ["orange", "red"] }
] }
```

上海未来 2 小时内可能下雨时提醒（情况变成了这样，用 match）。只请求 2 小时的预报；雨停不足 60 分钟又下的不重复提醒：

```
{
  "service": "qweather",
  "endpoint": "weather_hourly",
  "params": { "latitude": 31.23, "longitude": 121.47, "hours": 2, "localTime": true },
  "interval_minutes": 30,
  "trigger": "match",
  "items": "hours",
  "where": { "any": [
    { "field": "precipitation.probability", "op": "gte", "value": 0.5 },
    { "field": "condition.text", "op": "contains", "value": "雨" }
  ] },
  "rearm_minutes": 60,
  "title": "forecastTime",
  "show": ["forecastTime", "condition.text", "precipitation.probability", "temperature.value"],
  "mode": "reply"
}
```

上海的气温降到 10 度以下时提醒（接口返回单个对象，items 填空字符串）：

```
{
  "service": "qweather",
  "endpoint": "weather_now",
  "params": { "latitude": 31.23, "longitude": 121.47, "localTime": true },
  "interval_minutes": 30,
  "trigger": "match",
  "items": "",
  "where": { "field": "temperature.value", "op": "lt", "value": 10 },
  "rearm_minutes": 180,
  "title": "condition.text",
  "show": ["validTime", "temperature.value", "condition.text"],
  "mode": "reply"
}
```

示例中的服务不一定已安装，当前可用服务见 read_docs 的工具说明。

## 创建之后

- 仅需监听一段时间时（「这三天帮我盯着」），创建时填 until（截止日期，含当天），过了截止日期任务自动结束、不另行通知；无需另建任务到时取消。
- 修改用 update_task，monitor 里仅填写要修改的字段；params、where、show 一经填写即整体替换，须填写完整。修改 interval_minutes、title、show、mode、rearm_minutes、action 立即生效。修改 service、endpoint、params、items、key、trigger 时引擎会重新执行一次请求，成功后才生效；此时已存在的条目不算新条目，已成立的条件不触发。where 的修改：trigger 为 new 时立即生效；为 match 时引擎重新执行一次请求，以当时的结果为起点，此次不触发。
- 修改 mode 时确认 action 是否仍然对应：原来写的是「说一声」、现在改为仅记录的，同时修改 action。
- 取消用 cancel_task。查看有哪些任务、上次执行的情况、match 的任务条件当前是否成立，用 list_tasks。
- 有人问「为什么没有通知」时：先用 list_tasks 查看任务的状态和上次执行的情况，再用 call_service 核对当前的数据，如实说明原因。
- new 的任务查看已保存的条目（事件里仅列标题的、之前触发过的）用 read_feed，它不向服务发起请求。
- 执行失败（网络不通、账号异常、当天额度用完）时引擎会自动间隔重试，无需处理。连续失败满 6 小时，你会收到一条 `<event type="monitor-failed">`，届时把情况告诉此会话里的人。
- 每个会话最多 20 个进行中的任务，监听任务计算在内。CLI 会话不能创建。
- 监听间隔越短，消耗的请求越多，而每个服务每天的请求次数有上限。没有特殊理由时，使用服务文档建议的间隔。
