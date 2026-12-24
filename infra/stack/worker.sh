#!/bin/sh
# Placeholder worker (real job runner is T-141): idles and logs a heartbeat.
touch /tmp/alive
while true; do
  echo "worker placeholder"
  sleep 30
done
