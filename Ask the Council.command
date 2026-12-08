#!/bin/zsh
# Double-click to give Claude, ChatGPT, Avion and Curious one problem to talk through.
# Talk only: they change nothing. Each run uses your Claude, ChatGPT and Hermes allowances.
cd "${0:A:h}" && python3 -m commons.council
echo
read "?Press Return to close."
