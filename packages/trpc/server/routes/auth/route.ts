import { z } from "zod";
import { userService } from "../../services";
import { authenticatedProcedure, publicProcedure, router } from "../../trpc";
import { clearAuthenticationCookie, getAuthenticationCookie, setAuthenticationCookie } from "../../utils/cookie";
import { generatePath } from "../../utils/path-generator";
import { createUserWithEmailAndPasswordInputModel, createUserWithEmailAndPasswordOutputModel, getLoggedInUserInfoInputModel, getLoggedInUserInfoOutputModel, signInUserWithEmailAndPasswordInputModel, signInUserWithEmailAndPasswordOutputModel, updateProfileInputModel, updateProfileOutputModel } from "./model";

const TAGS = ["Authentication"];
const getPath = generatePath("/authentication");

export const authRouter = router({
  createUserWithEmailAndPassword: publicProcedure.meta({
    openapi: {
      method: 'POST',
      path: getPath('/createUserWithEmailAndPassword'),
      tags: TAGS
    }
  })
    .input(createUserWithEmailAndPasswordInputModel)
    .output(createUserWithEmailAndPasswordOutputModel)
    .mutation(async ({ input, ctx }) => {
      const { fullName, email, password } = input

      const { id, token } = await userService.createUserWithEmailAndPassword({
        fullName, email, password
      })

      setAuthenticationCookie(ctx, token)

      return {
        id
      }
    }),

  signInUserWithEmailAndPassword: publicProcedure.meta({
    openapi: {
      method: 'POST',
      path: getPath('/signInUserWithEmailAndPassword'),
      tags: TAGS
    }
  })
    .input(signInUserWithEmailAndPasswordInputModel)
    .output(signInUserWithEmailAndPasswordOutputModel)
    .mutation(async ({ input, ctx }) => {
      const { email, password } = input

      const { id, token } = await userService.signInUserWithEmailAndPassword({
        email, password
      })

      setAuthenticationCookie(ctx, token)

      return {
        id
      }
    }),

  getLoggedInUserInfo: authenticatedProcedure
    .meta({
      openapi: {
        method: 'POST',
        path: getPath('/getLoggedInUserInfo'),
        tags: TAGS,
        protect: true
      }
    })
    .input(getLoggedInUserInfoInputModel)
    .output(getLoggedInUserInfoOutputModel)
    .query(async ({ ctx }) => {

      const { id, email, fullName, profileImageUrl } = await userService.getUserInfoById(ctx.user.id)

      return {
        id,
        email,
        fullName,
        profileImageUrl
      }
    }),

  signOut: publicProcedure
    .meta({
      openapi: {
        method: 'POST',
        path: getPath('/signOut'),
        tags: TAGS,
      }
    })
    .input(z.object({}).optional())
    .output(z.object({ success: z.boolean() }))
    .mutation(async ({ ctx }) => {
      clearAuthenticationCookie(ctx)
      return { success: true }
    }),

  updateProfile: authenticatedProcedure
    .meta({
      openapi: {
        method: 'POST',
        path: getPath('/updateProfile'),
        tags: TAGS,
        protect: true
      }
    })
    .input(updateProfileInputModel)
    .output(updateProfileOutputModel)
    .mutation(async ({ input, ctx }) => {
      return userService.updateProfile({ id: ctx.user.id, fullName: input.fullName })
    }),
});
