#!/bin/bash
cd /home/aarav/apps/nectic || exit 1
export PATH=/home/aarav/.local/node22/bin:$PATH
while true; do
  echo "[$(date -Is)] nectic starting" >> /home/aarav/apps/nectic/nectic.log
  node src/index.js >> /home/aarav/apps/nectic/nectic.log 2>&1
  code=$?
  echo "[$(date -Is)] nectic exited code=$code; restart in 5s" >> /home/aarav/apps/nectic/nectic.log
  sleep 5
done
