import { Type } from "@fastify/type-provider-typebox";
import type { AppInstance, RouteContext } from "../context.ts";
import { getAuth, requireAuth } from "../hooks/guards.ts";

const CreateWorkspaceBody = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 128 }),
  description: Type.Optional(Type.String({ maxLength: 512 })),
  defaultModel: Type.Optional(Type.String({ maxLength: 128 })),
  defaultThinking: Type.Optional(Type.String({ maxLength: 32 })),
});

const IdParams = Type.Object({ id: Type.String({ minLength: 1 }) });

export async function registerWorkspaceRoutes(
  app: AppInstance,
  { workspacesService }: RouteContext,
): Promise<void> {
  if (!workspacesService) {
    return;
  }

  app.get("/api/workspaces", { preHandler: [requireAuth] }, async (request) => {
    const items = await workspacesService.list(getAuth(request).userId);
    return { workspaces: items };
  });

  app.post(
    "/api/workspaces",
    { preHandler: [requireAuth], schema: { body: CreateWorkspaceBody } },
    async (request, reply) => {
      const workspace = await workspacesService.create(getAuth(request).userId, request.body);
      return reply.code(201).send({ workspace });
    },
  );

  app.get(
    "/api/workspaces/:id",
    { preHandler: [requireAuth], schema: { params: IdParams } },
    async (request) => {
      const workspace = await workspacesService.getDetail(getAuth(request).userId, request.params.id);
      return { workspace };
    },
  );
}
