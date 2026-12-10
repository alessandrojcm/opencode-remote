# Login shells on a base-image Sprite find the image's tools: ~/.local/bin (GitButler, the
# provisioned fs agent and OpenCode) and mise's shims (node, pnpm, fnox and the rest).
case ":$PATH:" in
  *:/usr/local/share/mise/shims:*) ;;
  *) PATH="/usr/local/share/mise/shims:$PATH" ;;
esac
case ":$PATH:" in
  *:"$HOME/.local/bin":*) ;;
  *) PATH="$HOME/.local/bin:$PATH" ;;
esac
export PATH
