from __future__ import annotations

from pathlib import Path

from .config import Config
from .global_config import load_global_config


def load_config(vault_str: str | None = None, **kwargs) -> Config:
    """Resolve vault path and return a Config.

    Resolution order: argument → OLW_VAULT env → global config → wiki.toml
    auto-discovery in CWD parents. Raises RuntimeError if nothing found.
    """
    import os

    if vault_str is None:
        vault_str = os.environ.get("OLW_VAULT")

    if vault_str is None:
        gcfg = load_global_config()
        vault_str = gcfg.vault if gcfg and gcfg.vault else None

    if vault_str is None:
        cwd = Path.cwd()
        for parent in [cwd, *cwd.parents]:
            if (parent / "wiki.toml").exists():
                vault_str = str(parent)
                break

    if not vault_str:
        raise RuntimeError(
            "No vault found. Set OLW_VAULT, run `olw setup`, or cd into a vault directory."
        )

    vault_path = Path(vault_str).expanduser().resolve()
    if not vault_path.exists():
        raise RuntimeError(f"Vault path does not exist: {vault_path}")

    return Config.from_vault(vault_path, **kwargs)
