# OpenCode Durable Runners

An experiment in running OpenCode V2 sessions durably on Cloudflare, detached from any user device, with tools executing on throwaway Namespace machines.

## Language

**User**:
A person with their own isolated set of Projects, credentials, and Sessions.
_Avoid_: Account, tenant, customer

**Project**:
A code repository plus the settings a User keeps for working on it, including its Blueprint.
_Avoid_: Workspace, repo (when meaning the settings too)

**Session**:
One OpenCode conversation with an agent, living in the Brain, scoped to a Project.
_Avoid_: Run, thread, chat

**Brain**:
The OpenCode server and agent loop running inside a Cloudflare Durable Object; it holds Session state and outlives any Devbox.
_Avoid_: Server, backend, runner

**Devbox**:
A throwaway Namespace machine where one Session's tools execute; created for a Session and destroyed when it ends.
_Avoid_: Sandbox, instance, environment, dev box

**Blueprint**:
The recipe a Project uses to build a Devbox (base image, setup steps, services).
_Avoid_: Template, environment, image

**Customization**:
A skill, plugin, or similar addition a User (or the agent acting for them) makes to their Brain, persisting independently of any Devbox.
_Avoid_: Extension, add-on, self-modification (as a noun)
