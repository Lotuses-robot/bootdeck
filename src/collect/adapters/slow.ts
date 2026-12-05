import type { JsonObject } from '../../util/json.ts';
import { isJsonObject } from '../../util/json.ts';
import type { SamplingContext, ScheduledTaskRecord, SlowAdapter } from '../types.ts';
import { readArray, readBoolean, readString } from '../types.ts';

export function createScheduledTaskAdapter(): SlowAdapter {
  return {
    id: 'scheduledTasks',
    tier: 'slow',
    query: (_context: SamplingContext) => ({ name: 'scheduledTasks', params: {} }),
    parse: (data: JsonObject): { tasks: readonly ScheduledTaskRecord[] } => {
      const tasks: ScheduledTaskRecord[] = [];
      for (const entry of readArray(data['scheduledTasks'])) {
        if (!isJsonObject(entry)) {
          continue;
        }
        const taskName = readString(entry['taskName']);
        const taskPath = readString(entry['taskPath']);
        if (taskName === null || taskPath === null) {
          continue;
        }
        tasks.push({
          taskName,
          taskPath,
          state: readString(entry['state']) ?? 'Unknown',
          enabled: readBoolean(entry['enabled']),
          logonTrigger: readBoolean(entry['logonTrigger']),
          bootTrigger: readBoolean(entry['bootTrigger']),
          execute: readString(entry['execute']),
          arguments: readString(entry['arguments']),
          workingDirectory: readString(entry['workingDirectory']),
          author: readString(entry['author']) ?? '',
          description: readString(entry['description']),
        });
      }
      return { tasks };
    },
  };
}
