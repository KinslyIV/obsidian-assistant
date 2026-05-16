from __future__ import annotations

import argparse
import os

import uvicorn

from obsidian_assistant.server.main import app


def parse_args() -> argparse.Namespace:
	parser = argparse.ArgumentParser(description="Run the Obsidian Assistant sidecar server")
	parser.add_argument("--host", default="127.0.0.1", help="Host to bind the server")
	parser.add_argument("--port", type=int, default=8000, help="Port to bind the server")
	parser.add_argument(
		"--vault",
		help="Path to the Obsidian vault (overrides OLW_VAULT)",
	)
	return parser.parse_args()


def main() -> None:
	args = parse_args()
	if args.vault:
		os.environ["OLW_VAULT"] = args.vault
	uvicorn.run(app, host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
	main()
