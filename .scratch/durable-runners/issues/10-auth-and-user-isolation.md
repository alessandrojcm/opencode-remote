# Auth and User isolation

Type: grilling
Status: open
Blocked by: 05, 09
Map: [../map.md](../map.md)

## Question

How does a User sign in, and how is the OpenCode server (password-only by default) protected so Users never see each other's data? Cloudflare Access vs an app-level auth library vs OAuth via GitHub; where the identity check happens (Worker in front of the DO routing to the User's Brain); how the PWA authenticates its event stream.
