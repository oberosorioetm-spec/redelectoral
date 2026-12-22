# syntax = docker/dockerfile:1

ARG NODE_VERSION=22.21.1
FROM node:${NODE_VERSION}-slim

LABEL fly_launch_runtime="Node.js"

WORKDIR /app

ENV NODE_ENV="production"

COPY --chown=node:node package.json server.mjs ./
COPY --chown=node:node lib ./lib
COPY --chown=node:node public ./public
COPY --chown=node:node supabase ./supabase

RUN mkdir -p /app/.data && chown -R node:node /app/.data

USER node

EXPOSE 3000
CMD [ "npm", "run", "start" ]
