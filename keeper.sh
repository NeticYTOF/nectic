#!/bin/bash
cd /home/aarav/apps/nectic || exit 0
[ -f .env ] || exit 0
if ! tmux has-session -t nectic 2>/dev/null; then
  tmux new-session -d -s nectic "/home/aarav/apps/nectic/run.sh"
fi
