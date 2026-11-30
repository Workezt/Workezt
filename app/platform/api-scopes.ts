import { RESOURCES } from "@/lib/core/api-v1";
import { ENTITIES } from "@/lib/core/entities";

export function platformApiScopes(modules: Set<string>) {
  const scopes = new Map<string, string[]>();
  for (const [resource, definition] of Object.entries(RESOURCES)) {
    const entity = ENTITIES[definition.entity];
    if (!modules.has(entity.module)) continue;
    const operations = [{ scope: entity.readPermission, method: "GET" }];
    if (definition.create) operations.push({ scope: entity.writePermission, method: "POST" });
    for (const { scope, method } of operations) {
      const endpoints = scopes.get(scope) ?? [];
      endpoints.push(`${method} /api/v1/${resource}`);
      scopes.set(scope, endpoints);
    }
  }
  return scopes;
}
