FROM node:24-alpine AS decision
WORKDIR /app
COPY packages/decision/package.json packages/decision/package-lock.json ./packages/decision/
RUN npm ci --prefix packages/decision
COPY --chown=node:node packages/decision ./packages/decision
USER node

FROM decision AS dashboard
USER root
COPY packages/dashboard/package.json packages/dashboard/package-lock.json ./packages/dashboard/
RUN npm ci --prefix packages/dashboard
COPY --chown=node:node packages/dashboard ./packages/dashboard
RUN chown node:node packages/dashboard
USER node
ARG NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build --prefix packages/dashboard
ENV NODE_ENV=production
EXPOSE 3107
CMD ["node", "packages/dashboard/node_modules/next/dist/bin/next", "start", "packages/dashboard", "--hostname", "0.0.0.0", "--port", "3107"]
