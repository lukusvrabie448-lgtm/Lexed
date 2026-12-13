import { NOT_ADMIN_ERR_MSG, UNAUTHED_ERR_MSG } from "@shared/const";
import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import type { TrpcContext } from "./context";
import { sdk } from "./sdk";

const OWNER_EMAIL = (process.env.LEXED_OWNER_EMAIL ?? "").trim().toLowerCase();

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
});

export const router = t.router;
export const publicProcedure = t.procedure;

const withActor = t.middleware(async opts => {
  const { ctx, next } = opts;
  const actor = ctx.user ?? (await sdk.getOrCreateGuestUser());
  return next({
    ctx: {
      ...ctx,
      actor,
    },
  });
});

export const actorProcedure = t.procedure.use(withActor);

const requireUser = t.middleware(async opts => {
  const { ctx, next } = opts;

  if (!ctx.user) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  }

  return next({
    ctx: {
      ...ctx,
      user: ctx.user,
    },
  });
});

export const protectedProcedure = t.procedure.use(requireUser);

export const adminProcedure = t.procedure.use(
  t.middleware(async opts => {
    const { ctx, next } = opts;

    const owner =
      Boolean(OWNER_EMAIL) && ctx.user?.email?.toLowerCase() === OWNER_EMAIL;
    if (!ctx.user || (ctx.user.role !== "admin" && !owner)) {
      throw new TRPCError({ code: "FORBIDDEN", message: NOT_ADMIN_ERR_MSG });
    }

    return next({
      ctx: {
        ...ctx,
        user: ctx.user,
      },
    });
  })
);

