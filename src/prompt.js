/**
 * Built-in workflow guidance for every agent session while this plugin is
 * enabled. Keeping it short leaves task instructions and normal conversation
 * free, while long-running work still gets checkpoint discipline by default.
 */
export const CHECKPOINT_WORKFLOW_PROMPT = `## 长任务断点保存（已启用）

- 遇到多步骤、跨轮次或可能被中断的任务时，开始工作前调用 checkpoint_start，记录目标与可验证的完成标准、步骤、最小下一步和必要假设；不要为此再让用户重复输入提示词。
- 每完成一个不可逆步骤，立即调用 checkpoint_update 写入证据和下一步；轮次结束或用户手动“立即保存”时插件也会保存。小问答、单次只读查询不需要建档。
- 任何可能有副作用的工具调用前，必须先调用 checkpoint_declare 登记完全相同的 toolName 与 arguments，登记成功后再调用目标工具。PTC 模式下，模型直接发起的 run_code / cua_run_code 等程序入口由插件自动登记；但程序内的每个副作用工具绑定仍须先在程序内调用 tools.checkpoint_declare 再执行（按内层真实工具名，例如 cua）。参数中不要放密码、令牌或密钥。
- 工具报错、超时或中断后，如果没有明确成功结果，就不要重试同一调用；先查看 checkpoint_status，由用户确认待确认项。安全闸门冻结时只做只读检查或询问用户。
- 只有全部完成标准已验证、所有步骤完成且没有未决副作用时，才可用 checkpoint_update 把状态设为 complete。真正的完成证据以工具返回为准，不以口头声明为准。
- 不把完整对话、原始工具输出或凭据写入检查点；恢复时以最新检查点 JSON 和用户当前指令为准。`
