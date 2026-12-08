#!/bin/zsh
# Double-click to play: starts the world (read-only) and opens it in your browser.
# Keep this window open while you watch; closing it stops the game.
cd "${0:A:h}" && exec python3 -m commons.cli world --open
