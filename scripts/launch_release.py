"""Prebuilt-front-end release bootstrap. External Python; no Node.js required."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys

ROOT=Path(__file__).resolve().parents[1]


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--check',action='store_true');args=parser.parse_args()
    home=Path(os.environ.get('MEMIVO_RELEASE_HOME',Path.home()/'AppData/Local/Memivo'))
    home.mkdir(parents=True,exist_ok=True)
    sys.path.insert(0,str(ROOT))
    import numpy, PIL, webview
    from desktop.application import Application
    if not (ROOT/'frontend/dist/index.html').is_file():
        raise RuntimeError('Extract the complete ZIP; the interface is missing.')
    from webview.platforms.winforms import _is_chromium
    if not _is_chromium():
        raise RuntimeError('Install Microsoft Edge WebView2 Runtime and .NET Framework 4.6.2 or later.')
    if args.check:
        info=dict(python=sys.version,interpreter=sys.executable,frontend=True,app=str(ROOT))
        (home/'release-check.json').write_text(json.dumps(info,indent=2),encoding='utf-8')
        return 0
    from spectrum_app import main as launch
    launch()
    return 0


if __name__=='__main__':
    raise SystemExit(main())
