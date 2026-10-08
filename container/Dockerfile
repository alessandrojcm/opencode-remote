FROM oven/bun:1.3.14

WORKDIR /workspace

# The PluginSandbox DO controls commands with ctx.container.exec(). Keep the
# base process idle so a native TypeScript/npm plugin can be installed and run.
CMD ["tail", "-f", "/dev/null"]
