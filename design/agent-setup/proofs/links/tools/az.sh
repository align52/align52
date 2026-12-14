# az: az login
export AZURE_CORE_COLLECT_TELEMETRY=0
CMD=(az login); VERSION_CMD="az version -o tsv 2>/dev/null; az --version | head -1"; TIMEOUT=45
