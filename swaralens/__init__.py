"""Swara Lens: isolate a vocal, find its swaras and ornaments, and slow them down."""

__version__ = "0.1.0"

SR = 44100          # working sample rate for all audio
HOP = 0.005         # seconds between pitch frames (5 ms keeps fast ornaments visible)
