import type { Destination } from "./live.js";

export function sessionHref(destination: Destination) {
  const query = new URLSearchParams();

  if (destination.directory) query.set("directory", destination.directory);

  if (destination.sessionID) query.set("session", destination.sessionID);

  return query.size ? `/?${query}` : "/";
}

export function destinationFromUrl(url: URL): Destination {
  return {
    directory: url.searchParams.get("directory") ?? "",
    sessionID: url.searchParams.get("session") ?? undefined,
  };
}
