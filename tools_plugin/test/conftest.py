"""tools_plugin 测试的路径注入:使 `import tools_plugin...` 与 `import src...` 均可解析。

pytest 默认只把测试文件的 basedir 加入 sys.path,而本测试既需要
``mofox_mc_adapter`` 目录(``tools_plugin`` 是包)也需要 neo-mofox 根
(工具模块内 ``from src.app.plugin_system.base import BaseTool``),
故在此仿照根项目 ``test/conftest.py`` 的 sys.path 注入模式。
"""

from __future__ import annotations

import sys
from pathlib import Path

PLUGIN_ROOT = Path(__file__).resolve().parents[2]  # mofox_mc_adapter/
NEO_ROOT = (
    Path(__file__).resolve().parents[4]
)  # neo-mofox/(plugins/mofox_mc_adapter/tools_plugin/test → 上 4 级)

for _p in (PLUGIN_ROOT, NEO_ROOT):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))
