# 企业微信客户 API

## 目标

企业微信机器人首次接触服务群时，可以从群名中提取客户编号并校验该客户是否
存在；校验成功后，把客户编号锁定到服务端提供的 `chat_id`。后续权限由这个
永久绑定解析，不能由模型、聊天正文或后来修改的群名切换身份。解析后，所有读取
与写入必须限定到该客户在 EPLUS 网站上原本可访问的数据。

## 鉴权

- 企业微信插件使用独立服务密钥访问 API；密钥仅保存在服务器环境变量和企业微信插件中。
- 群名中的客户编号只用于首次发现；成功后写入 `wechat_identity_bindings` 的有效绑定。
- 群聊优先使用 `chat_id`，单聊使用 `external_userid`。
- 每次调用都重新校验绑定状态和数据归属，解绑后立即失效。
- 已绑定群的群名若出现另一个客户编号，暂停客户数据工具并产生冲突告警；只有后台解绑/确认后才能改绑。
- 日志只保存工具名、结果码、耗时和审计记录，不保存聊天正文、图片内容或密钥。

## 工具清单

### 只读工具

| 工具 | 用途 |
| --- | --- |
| `get_customer_context` | 检查当前会话是否已经绑定客户，只返回脱敏身份 |
| `list_my_addresses` | 查询客户自己的收货地址，默认地址排在最前 |
| `query_my_package` | 使用订单号、国内单号、运单号或国际单号查询状态和物流轨迹 |
| `list_my_package_photos` | 返回客户自己包裹照片的 10 分钟短时签名链接 |
| `get_my_order` | 查询订单、包裹、批次、箱号及费用 |
| `list_my_batches` | 查询客户参与的批次、预计发货和预计到货日期 |
| `get_my_batch_fees` | 只返回该客户在指定批次内的运单和费用，不返回其他客户资料 |
| `diagnose_my_pending_intake` | 查找当前客户订单与滞留扫描的匹配、相似单号和未入库原因 |
| `get_forwarding_options` | 查询客户可用线路、默认地址和录单要求 |

所有扫描类输入必须先使用 `normalizeScanCode`，服务端通过
`resolveScanInput`/数据库 `scan_key` 解析，不能使用原始字符串精确匹配。

### 写入工具

| 工具 | 规则 |
| --- | --- |
| `prepare_forwarding_order` | 校验单号、线路、地址和物品，生成待确认草稿，不写正式订单 |
| `confirm_forwarding_order` | 客户明确确认后，使用一次性确认令牌和幂等键创建订单 |
| `prepare_forwarding_update` | 读取最新订单并生成修改前后对照，不立即修改 |
| `confirm_forwarding_update` | 客户确认指定字段变更后写入；已进入不可修改阶段时拒绝并转人工 |
| `prepare_image_orders` | 解析图片为结构化草稿，标记缺失或低置信度字段，不保存原图 |
| `prepare_excel_orders` | 解析 Excel 为批量草稿，逐行返回校验结果和错误原因 |
| `confirm_bulk_orders` | 仅创建校验通过且被客户确认的行；幂等执行并返回逐行结果 |

## 强制确认

创建或修改前，机器人必须显示完整的客户可见摘要，包括订单/国内单号、物品、
数量、线路、地址、费用字段和具体变更。只有客户在当前会话明确确认后才能调用
确认工具。确认令牌绑定客户、会话、草稿内容和有效期，不能由模型自行生成或复用。

## 文件限制

- 图片：JPEG/PNG，单张不超过 8 MB；识别结果必须由客户确认。
- Excel：仅 `.xlsx`，提供固定模板；限制文件大小、行数和公式，拒绝宏文件。
- 批量导入逐行事务化：一行失败不应把其他行错误地标记为成功。
- 返回错误文件时仅包含该客户上传的原始行和错误原因。

## 不开放的能力

- 查询其他客户资料或根据聊天中输入的客户号切换身份。
- 付款、钱包扣款、退款、修改支付状态。
- 仓库入库、装箱、改批次、确认到货等员工操作。
- 永久公开包裹照片或附件地址。

## 企业微信插件配置

- 企业微信插件 URL（国内中转）：`https://wecom.epluscanada-cn.com/v1/wecom/customer-tools`
- 主系统上游 URL：`https://shopper.epluscanada.com/api/public/wecom-customer-tools`
- Method：`POST`
- Authentication：Service token
- Header name：`X-EPLUS-WECOM-TOKEN`
- Content-Type：`application/json`
- 服务端环境变量：`WECOM_AI_SERVICE_TOKEN`（至少 24 个随机字符）

每个工具请求都必须传入 `action`，并传递企业微信提供的 `chat_id`；单聊时传
`external_userid`。不要让模型填写 `customer_code` 或 `user_id`。

工具清单可以使用以下请求读取：

```json
{
  "action": "capabilities"
}
```

查询包裹示例：

```json
{
  "action": "query_my_package",
  "chat_id": "企业微信提供的群ID",
  "group_name": "当前群名",
  "tracking_number": "客户输入的单号"
}
```

修改运单必须连续调用 `prepare_forwarding_update` 和
`confirm_forwarding_update`。第二次调用只能使用第一次返回的
`confirmation_token`，机器人不得自行生成确认令牌。

