# Shows question 1 for Codex and OpenCode: fills the agents volume with the makers' installers; prints time, size and layout.
set -u
for a in codex opencode; do
  t0=$(date +%s); b0=$(du -sm "$HOME" | cut -f1)
  case $a in
    codex) curl -fsSL https://chatgpt.com/codex/install.sh | sh ;;
    opencode) curl -fsSL https://opencode.ai/v2/install | bash ;;
  esac
  echo "INSTALL $a rc=$? seconds=$(( $(date +%s)-t0 )) added_MB=$(( $(du -sm "$HOME" | cut -f1)-b0 ))"
done
chmod -R a+rX "$HOME"
echo "--- layout"; find "$HOME" -maxdepth 6 \( -type f -o -type l \) -size +100k -exec ls -la {} + ; find "$HOME" -maxdepth 6 -type l -exec ls -la {} +
echo "--- top"; ls -la "$HOME" "$HOME/.local/bin" "$HOME/.opencode/bin" 2>&1
