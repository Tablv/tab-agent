/**
 * 极简本地 JSON 文件持久化 Checkpointer（继承自 LangGraph MemorySaver）
 *
 * 教学价值：
 *   1. 零原生编译依赖（生产环境只需把这一行替换成 PostgresSaver / RedisSaver，图代码零改动）
 *   2. 落盘到 data/checkpoints.json，你可以直接打开看到状态机快照长什么样
 *   3. 支持真正的跨进程中断与恢复（进程 1 退出后，进程 2 启动并凭 thread_id 原地复活）
 */

import fs from "node:fs";
import path from "node:path";
import { MemorySaver } from "@langchain/langgraph";

function serialize(value) {
  return JSON.stringify(
    value,
    (_key, val) => {
      if (val instanceof Uint8Array) {
        return { __u8: Buffer.from(val).toString("base64") };
      }
      return val;
    },
    2
  );
}

function deserialize(raw) {
  return JSON.parse(raw, (_key, val) => {
    if (val && typeof val === "object" && typeof val.__u8 === "string" && Object.keys(val).length === 1) {
      return new Uint8Array(Buffer.from(val.__u8, "base64"));
    }
    return val;
  });
}

export class FileCheckpointSaver extends MemorySaver {
  constructor(filePath) {
    super();
    this.filePath = filePath;
    this._loadFromDisk();
  }

  _loadFromDisk() {
    if (!fs.existsSync(this.filePath)) return;
    const data = deserialize(fs.readFileSync(this.filePath, "utf-8"));
    this.storage = Object.assign(Object.create(null), data.storage || {});
    this.writes = Object.assign(Object.create(null), data.writes || {});
  }

  _saveToDisk() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(
      this.filePath,
      serialize({ storage: this.storage, writes: this.writes }),
      "utf-8"
    );
  }

  async put(config, checkpoint, metadata, newVersions) {
    const result = await super.put(config, checkpoint, metadata, newVersions);
    this._saveToDisk();
    return result;
  }

  async putWrites(config, writes, taskId) {
    await super.putWrites(config, writes, taskId);
    this._saveToDisk();
  }
}
