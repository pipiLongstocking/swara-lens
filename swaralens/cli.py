"""Command line: `python -m swaralens serve | analyze <file> | demo`."""
from __future__ import annotations

import argparse
import json
import sys
import warnings
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LIBRARY = ROOT / "library"
DEMO = ROOT / "demo"


def cmd_analyze(args: argparse.Namespace) -> int:
    warnings.filterwarnings("ignore")
    from .pipeline import analyse_file

    last = {"stage": None, "pct": -1}

    def progress(stage: str, frac: float) -> None:
        pct = int(frac * 100)
        if args.json:
            if stage != last["stage"] or pct != last["pct"]:
                print(json.dumps({"stage": stage, "progress": round(frac, 3)}), flush=True)
        elif stage != last["stage"]:
            print(f"  {stage}...", flush=True)
        last["stage"], last["pct"] = stage, pct

    try:
        meta = analyse_file(args.file, args.library, progress, title=args.title, sid=args.id)
    except Exception as exc:  # reported to the caller, which shows it to the user
        if args.json:
            print(json.dumps({"error": f"{type(exc).__name__}: {exc}"}), flush=True)
            return 1
        raise
    if args.json:
        print(json.dumps({"done": meta}), flush=True)
    else:
        print(f"\n  {meta['title']}")
        print(f"  Sa {meta['sa']} · {meta['scale']} · {meta['bpm']:.0f} BPM · "
              f"{meta['ornaments']} ornaments")
        print(f"  saved to {Path(args.library) / meta['id']}")
    return 0


def cmd_demo(_args: argparse.Namespace) -> int:
    """Regenerate the synthetic demo bundle that ships with the repo."""
    warnings.filterwarnings("ignore")
    from . import SR
    from .pipeline import analyse_stems, write_bundle
    from .synth import demo_audio

    vocals, backing, _truth = demo_audio()
    analysis = analyse_stems(vocals, backing, SR)
    meta = write_bundle(DEMO, vocals, backing, analysis,
                        "Demo phrase (synthetic voice)", "generated", "demo")
    print(f"demo written: Sa {meta['sa']}, {meta['scale']}, {meta['ornaments']} ornaments")
    return 0


def cmd_serve(args: argparse.Namespace) -> int:
    from .server import serve

    serve(port=args.port, open_browser=not args.no_open, library=Path(args.library))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="swaralens", description=__doc__)
    sub = parser.add_subparsers(dest="cmd")

    p = sub.add_parser("serve", help="start the app in your browser (default)")
    p.add_argument("--port", type=int, default=8642)
    p.add_argument("--no-open", action="store_true", help="don't open a browser tab")
    p.add_argument("--library", default=str(LIBRARY))
    p.set_defaults(fn=cmd_serve)

    p = sub.add_parser("analyze", help="analyse one audio file into the library")
    p.add_argument("file")
    p.add_argument("--title")
    p.add_argument("--id", help=argparse.SUPPRESS)
    p.add_argument("--library", default=str(LIBRARY))
    p.add_argument("--json", action="store_true", help=argparse.SUPPRESS)
    p.set_defaults(fn=cmd_analyze)

    p = sub.add_parser("demo", help="regenerate the built-in demo clip")
    p.set_defaults(fn=cmd_demo)

    args = parser.parse_args(argv if argv is not None else (sys.argv[1:] or ["serve"]))
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
