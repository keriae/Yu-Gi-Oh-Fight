# Web AI 决策与 Mac 对齐

以当前 Mac 的 `ResponsesDecisionController`、`ResponsesDuelPrompt`、`ResponsesDecisionMemory`、`ResponsesDuelHistory`、`ResponsesAiClient` 和 `ResponsesPromptBudget` 为基准。Mac 实现保持不变；Web 的服务器模型和浏览器直连模型读取相同决策契约。

| 已定位的差异 | 修复 |
| --- | --- |
| 人类 UI 快捷分支自动提交唯一但可取消的卡片选择；自动响应遗漏决策记忆 | AI 提示统一交给决策契约；可取消候选由模型判断，确定的自动选择仍验证并记录 |
| HTTP 转义后的 UTF-8 字节被当作 Token，历史过早裁剪 | 两端复用 `shared/content/ai/tokenizers/o200k_base.tiktoken`，按 Mac regex/BPE 和未转义内容计数 |
| Web 初始参数为 60 秒／2048／模型默认 | 与 Mac 对齐为 90 秒／4096／low；已有显式自定义值保留 |
| Web 额外把分身性格注入决策，Mac 只使用标准四字段输入 | 决策仅包含 card_texts／state／kind／prompt；分身备注保留在账号资料中 |
| UI 效果文案替换占位符、隐藏未知效果编号 | AI 使用 Mac 的原始 system/effect 描述与编号后备，保留问题编号、排序操作和方向 |
| 临时 Type=0 卡片及放置提示所有者不同；必选素材查询可覆盖提示身份 | 按 Mac 的卡库回退、提示归属及原始提示卡号处理 |
| 历史缺少成本／素材原因，历史保留容量另用字节估算 | 添加 Mac reason 文本，保留和请求预算均使用同一 tokenizer；模型只接收自身可见历史 |
| 附加 reasoning 参数覆盖 effort，Chat 未完成／拒绝回复仍可读为动作 | 对象递归合并，按实际输出上限预留；未完成和拒绝回复不提交核心 |

操作指令与分操作指南通过 `python -m tools.web.export_ai_duel_prompts` 从 Mac 源码导出。Web 直接读取 `shared/content/ai/duel-prompts.json`，`python -m tools.build_web --check` 校验导出是否过期，避免再次手工维护两份文本。

验证包括直接编译 Mac `PromptTokenCounter.cs` 得到的 22 组中英文、JSON、Unicode 与重复文本 golden；真实 portable OCG 引擎的可取消单候选与融合素材跟进；两条模型传输的 Schema、预算、纠错与拒绝处理；双方隐藏信息与决策记忆。普通 WindBot 人机及残局流程保留原有实现，并包含在受影响回归中。

服务器为两席可能使用不同浏览器预算的情况保留最多 2000000 Token 可见历史，每次请求按实际预算裁剪。浏览器自定义连接设置与凭证留在浏览器本地，不进入玩家数据库；服务器模型凭据由私密服务器配置提供。当前对局的重启恢复要求解释器及原生资源指纹一致，并验证完整 journal 和双方私有视图；决策记忆与可见历史随当前存档恢复。


定向验证：

```sh
python -m unittest tests.web.python.test_ai_decision tests.web.python.test_ai_memory tests.web.python.test_ai_state tests.web.python.test_ai_transport_parity tests.web.python.test_prompt_tokens
node --test --test-concurrency=1 tests/web/js/test_app_ai.mjs tests/web/js/test_prompt_token_counter.mjs
python -m tools.build_web --check
```

完整回归及原生核心、WindBot 和隔离 MySQL 配置要求见 [Web 回归测试](../../tests/web/README.md)。真实模型服务的浏览器直连验收另需端点允许站点来源和自定义请求头；模型调用应在独立账号和存储中进行。
