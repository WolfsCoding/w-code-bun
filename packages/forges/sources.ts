import type { IssueSource } from "../issues/types";
import type { Api } from "./http";
import { hostOf, services, type ServiceId } from "./services";

type Named = Pick<IssueSource, "name" | "repository">;
const readers: Partial<Record<ServiceId, (api: Api) => Promise<Named[]>>> = {};

/** The teams or projects of one tracker account. */
export async function sourcesOf(service: ServiceId, site: string, api: Api): Promise<IssueSource[]> {
  const found = (await readers[service]?.(api)) ?? [];
  return found.map(({ name, repository }) => ({
    service: services[service].name,
    host: hostOf(site),
    repository,
    name,
  }));
}
