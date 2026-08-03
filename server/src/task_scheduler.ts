/** 任务停止原因枚举(与 spec 3.1 一致)。 */
export type TaskStopReason =
  | 'completed'
  | 'manual'
  | 'timeout'
  | 'no_target_found'
  | 'path_unreachable'
  | 'pickup_failed'
  | 'cancelled_by_new_task' // 预留:未来支持同类型任务抢占;当前排队语义下不触发
  | 'bot_disconnected'
  | 'interrupted_by_damage';

/** 调度任务句柄:供外部查询状态与停止原因。 */
export interface TaskHandle {
  taskId: number;
  type: string;
  status: 'queued' | 'running' | 'finished';
  stopReason: TaskStopReason | '';
}

interface InternalTask extends TaskHandle {
  run: () => Promise<TaskStopReason>;
  onCancel?: () => void;
}

/**
 * 中央 FIFO 任务调度器:统一管理所有移动类长任务。
 *
 * 语义(纯排队,2026-08-03 裁决):
 * - 至多一个 running;新任务入队时若有 running 则排队,不抢占。
 * - running 完成/取消后自动启动队列中的下一个(cancel(running) = 停止当前并立即启动下一项)。
 * - cancel(queued) 仅移出队列;disconnect() 取消全部并清空队列,不重放。
 */
export class TaskScheduler {
  private queue: InternalTask[] = [];
  private running: InternalTask | null = null;
  private nextId = 1;

  enqueue(task: {
    type: string;
    run: () => Promise<TaskStopReason>;
    onCancel?: () => void;
  }): TaskHandle {
    const item: InternalTask = {
      taskId: this.nextId++,
      type: task.type,
      status: 'queued',
      stopReason: '',
      run: task.run,
      onCancel: task.onCancel,
    };
    if (this.running) {
      this.queue.push(item);
    } else {
      this.running = item;
      item.status = 'running';
      void this.execute(item);
    }
    return item;
  }

  cancel(taskId: number, reason: TaskStopReason): void {
    const queuedIdx = this.queue.findIndex(t => t.taskId === taskId);
    if (queuedIdx >= 0) {
      const item = this.queue[queuedIdx];
      this.queue.splice(queuedIdx, 1);
      item.status = 'finished';
      item.stopReason = reason;
      return;
    }
    if (this.running && this.running.taskId === taskId) {
      this.finishRunning(reason);
    }
  }

  getStatus(): { running: TaskHandle | null; queue: TaskHandle[] } {
    return {
      running: this.running ? { ...this.running } : null,
      queue: this.queue.map(t => ({ ...t })),
    };
  }

  disconnect(): void {
    for (const t of this.queue) {
      t.status = 'finished';
      t.stopReason = 'bot_disconnected';
      t.onCancel?.();
    }
    this.queue = [];
    if (this.running) this.finishRunning('bot_disconnected'); // queue 已空,不会重放
  }

  private finishRunning(reason: TaskStopReason): void {
    const item = this.running;
    if (!item) return;
    item.status = 'finished';
    item.stopReason = reason;
    item.onCancel?.();
    this.running = null;
    // 停止当前并立即启动下一项
    this.startNext();
  }

  private startNext(): void {
    if (this.running || this.queue.length === 0) return;
    const item = this.queue.shift()!;
    this.running = item;
    item.status = 'running';
    void this.execute(item);
  }

  private async execute(item: InternalTask): Promise<void> {
    const reason = await item.run();
    if (this.running?.taskId === item.taskId) {
      item.stopReason = reason;
      item.status = 'finished';
      this.running = null;
      this.startNext();
    }
  }
}
