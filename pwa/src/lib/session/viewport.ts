// effect-boundary: VisualViewport's browser event callbacks size the chat above a software keyboard
export function fitChatViewport(node: HTMLElement) {
  const viewport = window.visualViewport;
  let frame = 0;

  const update = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (!viewport || viewport.scale === 1)
        node.style.setProperty("--chat-height", `${viewport?.height ?? window.innerHeight}px`);
    });
  };

  update();
  viewport?.addEventListener("resize", update);
  window.addEventListener("resize", update);

  return () => {
    cancelAnimationFrame(frame);
    viewport?.removeEventListener("resize", update);
    window.removeEventListener("resize", update);
  };
}
