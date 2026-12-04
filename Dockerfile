####
# Build the web frontend
####

FROM alpine AS builder-web
WORKDIR /web/
RUN apk add --no-cache nodejs npm make git

# Make sure npm is up to date
RUN npm install -g npm

# Install yarn for web dependency management
RUN npm install -g yarn

# Install polymer CLI
RUN yarn global add polymer-cli

# Copy web source files
COPY web/ .

# Build the frontend
RUN make

####
# Build the go binary
####

FROM golang:alpine AS builder-go
RUN apk add --no-cache libjpeg-turbo-dev git g++ make
WORKDIR /go/src/timelapse-queue/

# Copy all source files.
COPY . .

# Copy built web package from the previous stage.
COPY --from=builder-web /web/build/ /go/src/timelapse-queue/web/build/

# Install go-bindata-assetfs executable for constructing our archive.
RUN go install github.com/go-bindata/go-bindata/...@latest
RUN go install github.com/elazarl/go-bindata-assetfs/...@latest

# Build the standalone executable.
RUN make build

####
# Compose everything into the final minimal image.
####

FROM alpine
WORKDIR /app
COPY --from=builder-go /go/src/timelapse-queue/timelapse-queue /app
RUN apk add --no-cache ffmpeg libjpeg-turbo

# Create mount points. The user is expected to bind their timelapse media
# directory to /mnt/fsroot and a persistent directory to /mnt/state for the
# SQLite queue database.
RUN mkdir -p /mnt/fsroot /mnt/state && chmod 777 /mnt/state
VOLUME ["/mnt/state"]

# Use local timezone.
# TODO use system time instead of hardcoded.
RUN apk add --no-cache tzdata
ENV TZ=America/Los_Angeles

EXPOSE 80
CMD ["./timelapse-queue", "--port", "80", "--port_ssl", "443", "--root", "/mnt/fsroot", "--state_dir", "/mnt/state"]
