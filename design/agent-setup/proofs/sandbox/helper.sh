#!/bin/bash
# apiKeyHelper: fetch the credential from the gateway over the internal network on each use.
echo "$(date +%s) helper ran" >> /tmp/helper.log
exec curl -fsS --max-time 5 http://gateway:8080/_helper/key
