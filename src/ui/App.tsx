import { useRef, useState } from "react";
import { useStream } from "./hooks/useStream";
import { useHealthCheck } from "./hooks/useHealthCheck";
import { useCommandRunner } from "./hooks/useCommandRunner";
import { StatusBar, type CommandStatusUI } from "./components/StatusBar";
import { ChatView } from "./components/ChatView";
import { ContextBar, type ContextBarHandle } from "./components/ContextBar";
import { InputBar } from "./components/InputBar";
import { HistoryBrowser } from "./components/HistoryBrowser";

export function App() {
	const stream = useStream();
	const connected = useHealthCheck();
	const [historyOpen, setHistoryOpen] = useState(false);
	const [commandStatus, setCommandStatus] = useState<CommandStatusUI>({ state: "idle" });

	const contextBarRef = useRef<ContextBarHandle>(null);

	const commandRunner = useCommandRunner({
		onStart: (id, name) => {
			stream.dispatch({ type: "ADD_COMMAND", id, name });
			setCommandStatus({ state: "running", name });
		},
		onFinish: (id, status) => {
			stream.dispatch({ type: "SET_COMMAND_STATUS", id, status });
			setCommandStatus({ state: status });
		},
	});

	const onSend = async (text: string) => {
		const handle = contextBarRef.current;
		if (!handle) return;
		const context = handle.getContext();
		await stream.send(text, context);
		handle.clearAfterSend();
	};

	const onCommand = (name: string) => {
		const handle = contextBarRef.current;
		if (!handle) return;
		const ctx = handle.getContext();
		const paths = [
			...(ctx.current_file ? [ctx.current_file] : []),
			...ctx.attached_files,
			...ctx.attached_folders,
		];
		void commandRunner.run(name, paths);
	};

	return (
		<div className="sidecar-panel">
			<StatusBar
				connected={connected}
				commandStatus={commandStatus}
				onHistoryClick={() => setHistoryOpen(true)}
				onNewConversation={() => { void stream.newConversation(); }}
			/>
			<ChatView
				messages={stream.state.messages}
				live={stream.state.live}
				awaitingToolId={stream.state.awaitingToolId}
				onDecideToolCall={(_id, d) => stream.decideToolCall(d)}
				onRetry={() => stream.retry()}
			/>
			<div className="sidecar-input-area">
				<ContextBar ref={contextBarRef} />
				<InputBar
					connected={connected}
					isStreaming={stream.state.isStreaming}
					awaitingToolDecision={stream.state.awaitingToolId !== null}
					isCommandRunning={commandStatus.state === "running"}
					onSend={onSend}
					onStop={() => stream.stop()}
					onOpenPicker={() => contextBarRef.current?.openPicker()}
					onCommand={onCommand}
				/>
			</div>
			<HistoryBrowser
				isOpen={historyOpen}
				onClose={() => setHistoryOpen(false)}
				onLoad={(msgs, sid) => { void stream.loadConversation(msgs, sid); }}
			/>
		</div>
	);
}
