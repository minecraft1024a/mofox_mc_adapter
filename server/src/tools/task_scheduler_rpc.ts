import type MCBot from '../bot.js';
import type { RpcHandler } from './index.js';

/**
 * 调度器状态诊断 RPC（task_scheduler_status）。
 *
 * 仅供 Python 端诊断调度器状态使用，**不暴露给 LLM**（Python 端不注册
 * 对应 BaseTool）。返回 running / queue 快照，字段为 snake_case 与
 * 现有 bridge RPC 返回风格一致。args 无参数。
 */
export const taskSchedulerStatusHandler: RpcHandler = async (bot: MCBot) => {
  if (!bot.isOnline()) throw new Error('task_scheduler_status: bot 未连接');
  const st = bot.getTaskSchedulerStatus();
  return {
    running: st.running
      ? {
          task_id: st.running.taskId,
          type: st.running.type,
          status: st.running.status,
          stop_reason: st.running.stopReason,
        }
      : null,
    queue: st.queue.map(t => ({
      task_id: t.taskId,
      type: t.type,
      status: t.status,
      stop_reason: t.stopReason,
    })),
  };
};
