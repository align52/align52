set -eu
cat > package.json <<'JSON'
{"name":"icon-compatibility","private":true,"dependencies":{"mui-icons-5":"npm:@mui/icons-material@5.16.14","mui-icons-6":"npm:@mui/icons-material@6.4.12","mui-icons-7":"npm:@mui/icons-material@7.0.2"}}
JSON
npm install --ignore-scripts --legacy-peer-deps --no-audit --no-fund --fetch-retries=1 --fetch-timeout=90000
files=$(find node_modules -type f | wc -l)
echo "Installed $files package files."
test "$files" -gt 100000
