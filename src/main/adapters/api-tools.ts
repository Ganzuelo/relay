import { CallToolResultSchema, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { RELAY_TOOLS_ASK, type RunContext } from './types';

const API_TOOLS = new Set([
  'list_skills', 'find_skills', 'load_skill', 'read_skill_file', 'propose_skill', 'update_skill',
  'list_agents', 'send_message', 'handoff_task', 'delegate_task', 'notify_user', 'wait_for_user',
  'list_work', 'report_work', 'acknowledge_review', 'review_work', 'resolve_work', 'set_task_contract', 'claim_areas',
  'list_tickets', 'manage_ticket', 'list_project_tasks', 'manage_project_task',
  'remember', 'recall', 'update_memory', 'forget_memory', 'rate_memory', 'session_search',
  'list_routines', 'manage_routine',
]);
export const MAX_TOOL_ROUNDS = 16;
const MAX_TOOL_CALLS = 32;
const MAX_TOOL_OUTPUT = 48_000;

interface ToolCall { id: string; name: string; input: unknown }
interface ToolResult { text: string; isError: boolean }
export interface ApiTools {
  definitions: Tool[];
  call(call: ToolCall): Promise<ToolResult>;
}

export async function withApiTools(ctx: RunContext, run: (tools: ApiTools) => Promise<void>): Promise<void> {
  const client = await ctx.apiRelay?.connect();
  try {
    ctx.signal.throwIfAborted();
    const definitions: Tool[] = [];
    if (client) {
      let cursor: string | undefined;
      do {
        const page = await client.listTools({ cursor }, { signal: ctx.signal });
        definitions.push(...page.tools.filter(tool => API_TOOLS.has(tool.name)
          && (ctx.bot.permissions !== 'read-only' || !RELAY_TOOLS_ASK.includes(tool.name))));
        cursor = page.nextCursor;
      } while (cursor);
    }
    const allowed = new Set(definitions.map(tool => tool.name));
    const called = new Set<string>();
    await run({
      definitions,
      async call({ id, name, input }) {
        ctx.signal.throwIfAborted();
        if (!id || called.has(id)) throw new Error('The provider returned a missing or repeated Relay tool call ID.');
        if (called.size >= MAX_TOOL_CALLS) throw new Error('This turn reached the Relay tool call limit.');
        called.add(id);
        const tool = { id, name: `relay · ${name}`, detail: '' };
        ctx.emit({ type: 'tool', ...tool, status: 'running' });
        let result: ToolResult;
        try {
          if (!client || !allowed.has(name)) throw new Error(`Relay tool ${name} is unavailable in this turn.`);
          const args: unknown = typeof input === 'string' ? JSON.parse(input) : input;
          if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Tool arguments must be a JSON object.');
          if (RELAY_TOOLS_ASK.includes(name)) {
            const approved = await ctx.requestApproval({ title: `Allow Relay tool ${name}?`, detail: JSON.stringify(args, null, 2) });
            if (!approved) throw new Error('The user declined this tool call.');
          }
          ctx.signal.throwIfAborted();
          const reply = CallToolResultSchema.parse(await client.callTool({ name, arguments: args as Record<string, unknown> },
            CallToolResultSchema, { signal: ctx.signal, timeout: 3_600_000 }));
          ctx.signal.throwIfAborted();
          const output = reply.content.map(block => block.type === 'text' ? block.text : JSON.stringify(block)).join('\n');
          result = {
            text: output.length > MAX_TOOL_OUTPUT ? output.slice(0, MAX_TOOL_OUTPUT) + '\n[Relay tool output truncated]' : output,
            isError: reply.isError === true,
          };
        } catch (error) {
          ctx.emit({ type: 'tool', ...tool, status: 'error', output: ctx.signal.aborted ? 'Tool call stopped.' : (error as Error).message });
          ctx.signal.throwIfAborted();
          return { text: (error as Error).message, isError: true };
        }
        ctx.emit({ type: 'tool', ...tool, status: result.isError ? 'error' : 'done', output: result.text });
        return result;
      },
    });
  } finally {
    await client?.close();
  }
}

/** OpenAI tool result messages have no separate error field. */
export function toolResultText(result: ToolResult): string {
  return result.isError ? `Relay tool error: ${result.text}` : result.text;
}
