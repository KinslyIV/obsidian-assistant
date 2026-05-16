export interface PluginSettings {
	port: number;
	autoAttach: boolean;
	apiKey: string;
	apiUrl: string;
	enabledModels: string[];
	activeModel: string;
}

export interface ChatContext {
	current_file: string | null;
	attached_files: string[];
	attached_folders: string[];
}

export interface ChatPayload {
	message: string;
	session_id: string | null;
	context: ChatContext;
}

export type ToolAction = "write_note" | "edit_note" | "python_repl";
export type ToolStatus = "pending" | "approved" | "rejected" | "modified";

export interface ToolCall {
	id: string;
	action: ToolAction;
	prompt: string;
	path: string;
	content: string;
	status: ToolStatus;
	final_content: string | null;
	reason: string | null;
}

export interface ToolCallEvent {
	type: "tool_call";
	tool_call: ToolCall;
}

export interface ToolResultEvent {
	type: "tool_result";
	message: ToolMessage;
}

export interface SilentEvent {
	type: "tool";
	message: string;
}

export type StreamEvent =
	| { type: "token"; content: string }
	| { type: "thinking"; content: string }
	| SilentEvent
	| { type: "done"; session_id?: string }
	| { type: "canceled" }
	| { type: "error"; message: string }
	| ToolCallEvent
	| ToolResultEvent;

export type CommandStatus = "running" | "completed" | "failed";

export interface UserMessage {
	id: string;
	role: "user";
	content: string;
	timestamp: number;
	context?: ChatContext | null;
}

export interface AssistantMessage {
	id: string;
	role: "assistant";
	content: string;
	timestamp: number;
	thinking?: string | null;
	context?: ChatContext | null;
}

export interface CommandMessage {
	id: string;
	role: "command";
	content: string;
	timestamp: number;
	command: string;
	command_id: string;
	command_status: CommandStatus;
	command_log?: string | null;
}

export interface ToolMessage {
	id: string;
	role: "tool";
	content: string;
	timestamp: number;
	tool_action: ToolAction;
	tool_path: string;
	tool_status: "approved" | "rejected" | "modified";
	tool_final_content: string | null;
	tool_reason: string | null;
	result?: string | null;
}

export type Message = UserMessage | AssistantMessage | CommandMessage | ToolMessage;

export interface Conversation {
	session_id: string;
	topic: string;
	created_at: number;
	updated_at: number;
	message_count?: number;
	messages?: Message[];
}

export interface AttachedItem {
	path: string;
	type: "file" | "folder";
}
