# 监听任务的写法

监听任务由引擎按固定的间隔执行一个服务接口的请求，符合触发规则时触发、通知你；未触发时你不会收到任何消息。

适用：有人要求「某地有新的预警就说一声」「快下雨的时候提醒我」「降到 10 度以下告诉我」，且有服务的接口能查到这件事。只查一次的，直接用 call_service；到某个时刻做一件事的，创建定时任务。

## 先选触发规则

选错触发规则时，任务照常执行，但不会按用户的要求触发。

- new（出现新条目时触发）：要通知的是「来了一条新的」。接口返回一个列表，每个条目有自己的编号，发布后内容基本不变，如预警、文章、新版本。where 仅在条目首次出现时判断一次。
- match（条件成立时触发）：要通知的是「情况变成了这样」。数据随时间变化，如天气预报、实时天气、价格、数量。每次执行都用最新的数据重新判断 where。

反例：用 new 监听逐小时预报、以时段的时刻作 key：之后预报由多云改为有雨，该时段的编号已出现过，不会触发。此类需求一律用 match。

## 步骤

1. 用 read_docs 读该服务的文档，确定接口。接口的文档里有「用于监听」一节时，照其中的描述填写，再按用户的要求修改。
2. 参数需要预先查询的（如地名查成经纬度），先用 call_service 查好再填入。不确定返回数据的结构时，也先用 call_service 调用一次，确认条目在哪一层、各字段的名字。
3. 用 try_monitor 测试。结果的第一行提到警告时，先处理警告；有问题就修改后重新测试。
4. 用 create_task 创建：kind 填 monitor，monitor 填描述，action 填触发时要做什么。创建时引擎会再执行一次请求，失败则不创建。
5. 直接创建，无需事先询问。创建后告诉要求监听的用户：监听对象、监听间隔、什么情况下会通知；用户的要求中做不到的部分，如实说明。

## 描述的字段

{{fields}}

## 字段的路径

items、key、title、show 和 where 里的 field 填的都是路径：各层的字段名用点连接，如 `messageType.code`。

- items 从返回数据的最外层算起；返回数据本身就是列表时填空字符串。
- 其余的从每个条目的内部算起。
- trigger 为 match 时，items 可以指向单个对象（如实时天气的返回；返回数据本身就是对象时填空字符串），视为仅有一个条目。

## 监听范围（where）

- trigger 为 new：未填写时所有新条目都触发；填写后仅符合条件的新条目才触发。
- trigger 为 match：必填。获取到的条目中有一条符合即为成立，没有条目时为不成立。

单个条件写作 `{ "field": 路径, "op": 比较方式, "value": 值 }`。比较方式：

{{ops}}

contains 按文本片段匹配：匹配「AI」时也会匹配到 email。需要精确匹配时，在 action 里写明触发后再自行筛选。

多个条件用 all（全部满足）或 any（满足任意一个）组合，可以嵌套：`{ "all": [ 条件, { "any": [ 条件, 条件 ] } ] }`

## new 的触发规则

- 创建时已存在的条目不算新条目。
- 出现新条目（key 未出现过）且符合 where 时，引擎把它们合并成一条 `<event type="monitor">` 写入此会话，其中有 action 和每个条目的 show 字段；未写出内容的条目用 read_feed 查看。
- 条目的内容变化不算新条目，条目消失也不处理。
- where 仅在条目首次出现时判断一次，之后内容变化（如评论数上涨）不会再触发。不要用随时间变化的字段作条件，此类需求用 match。

## match 的触发规则

- 由不成立变为成立时触发一次，写入一条 `<event type="monitor">`，其中有 action 和符合的条目的 show 字段；持续成立期间不再触发，变为不成立后重新待命。不再成立时不通知。
- 创建时已成立的不触发：create_task 的结果会列出符合的条目，由你直接告诉要求监听的用户。
- rearm_minutes：条件时有时无时填写（阵雨停了又下、数值在门槛上下波动）。条件须连续不成立满此时长才重新待命，不足时又成立的视为同一轮。取值宜为 interval_minutes 的整数倍。
- 列表按整体判断，不区分是哪一条，请求的范围越大越容易连成一片：前一场雨还在预报范围内时，后一场进入范围不会再触发。范围取够用的最小值。
- 执行失败的那一次不改变条件的状态。
- 此类任务不保存条目，read_feed 不可用；当前的数据用 call_service 获取。

## 处理方式（mode）

- reply：触发你回复一次，照 action 去做。
- record：仅写入会话，不触发回复；下次有人找你时你能看到。
- decide：触发你回复一次，由你判断任务触发后得到的结果是否值得告知用户；不值得告知时仅回复 `{{marker}}`，此次回复不会发出，也不会保留在会话中。适用于「要紧的再说」「你看着办」这类要求，判断标准写进 action，标记无需写进 action。

## 上限

{{limits}}

## 示例

服务文档里有「用于监听」一节的接口，照那里的描述填写。下面两个示例仅用于说明描述的样子，其中的服务不一定已安装。

new：监听上海的天气预警，新发布的和更新的都通知，取消的不通知：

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
  "show": ["description", "senderName", "severity", "expireTime", "instruction"],
  "mode": "reply"
}
```

match：上海的气温降到 10 度以下时提醒。接口返回单个对象，items 填空字符串；回升不足 180 分钟又降下来的不重复提醒：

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
  "show": ["validTime", "temperature.value"],
  "mode": "reply"
}
```

action 写成能单独看懂的一句话，写明地名和通知对象（要求监听的人，或群里的所有人），如「上海（31.23, 121.47）有新的天气预警时告诉小明：是什么预警、谁发布的、到什么时候」。

## 创建之后

- 截止日期：仅需监听一段时间时，创建时填 until（含当天），到期自动结束、不另行通知；修改用 update_task 的 until，填 null 为去掉。
- 修改用 update_task，monitor 里仅填写要修改的字段；params、where、show 须填写完整。
  - 立即生效：interval_minutes、title、show、mode、rearm_minutes、action；trigger 为 new 时的 where。
  - 重新执行一次请求，成功后才生效，此次不触发：service、endpoint、params、items、key、trigger；trigger 为 match 时的 where。
  - trigger 改为 match 时 key 填 null；改为 new 时填写 key，rearm_minutes 填 null。
  - 改了 mode 时一并核对 action。监听任务和定时任务不能互相转换。
- 取消用 cancel_task，查看状态用 list_tasks，查看 new 的任务保存的条目用 read_feed。
- 有人问为什么没有通知：先用 list_tasks 查看状态，再用 call_service 核对当前的数据。
- 执行失败时引擎自动重试；连续失败满 6 小时，你会收到 `<event type="monitor-failed">`，届时告诉此会话里的人。
- 每个会话最多 20 个进行中的任务（含监听任务），CLI 会话不能创建。无特殊理由时，使用服务文档建议的间隔。
