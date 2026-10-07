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
_Avoid_: Run, thread, chat, login session

**Sign-in**:
One browser or device signed in as a User. Signing out or expiring ends the Sign-in, never a Session.
_Avoid_: Login session, session (when meaning authentication)

**Brain**:
The OpenCode server and agent loop running inside a Cloudflare Durable Object; each User has exactly one, holding all their Projects' Sessions and their global Customizations, and it outlives any Devbox.
_Avoid_: Server, backend, runner

**Devbox**:
A throwaway Namespace machine where one Session's tools execute. A Session has at most one Devbox at a time but may go through several over its life: an idle Devbox is stopped, then destroyed, and a fresh one is built when the Session resumes. The Session's work carries over between them in version control, not on the machine.
_Avoid_: Sandbox, instance, environment, dev box

**Blueprint**:
The recipe a Project uses to build a Devbox (base image, setup steps, services). Distinct from a **Namespace Blueprint**, Namespace's own stored Devbox definition, which may be one way a Blueprint is realized.
_Avoid_: Template, environment, image

**Customization**:
A skill, plugin, agent, command, instruction, or config a User (or the agent acting for them) adds to OpenCode, at one of two levels, as in vanilla OpenCode. A **global Customization** belongs to the User, applies to all their Projects, and persists in the Brain independently of any Devbox. A **Project Customization** lives in the Project's repository and persists through version control.
_Avoid_: Extension, add-on, self-modification (as a noun)
