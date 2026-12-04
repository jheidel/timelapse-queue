####
# Build the web frontend
####

FROM alpine AS builder-web
WORKDIR /web/
RUN apk add --no-cache nodejs yarn

# Install web dependencies in a separate cached layer so source edits don't
# trigger a full dependency reinstall.
COPY web/package.json web/yarn.lock ./
RUN yarn install --frozen-lockfile

# Copy web source files and build the frontend.
COPY web/ .
RUN yarn build

####
# Build the go binary
####

FROM golang:alpine AS builder-go
RUN apk add --no-cache libjpeg-turbo-dev git g++ make

# Install go-bindata-assetfs tools in a cached layer independent of app source.
RUN go install github.com/go-bindata/go-bindata/...@latest && \
    go install github.com/elazarl/go-bindata-assetfs/...@latest

WORKDIR /go/src/timelapse-queue/

# Download Go modules and pre-compile heavy CGO dependencies in a cached layer.
COPY go.mod go.sum ./
RUN go mod download && \
    go build github.com/mattn/go-sqlite3 gorm.io/driver/sqlite gorm.io/gorm github.com/pixiv/go-libjpeg/jpeg

# Copy Go source files and pre-compile internal packages before embedding web
# assets so frontend-only changes don't recompile Go packages.
COPY Makefile main.go ./
COPY engine/ ./engine/
COPY filebrowse/ ./filebrowse/
COPY process/ ./process/
COPY util/ ./util/
RUN go build ./engine/... ./filebrowse/... ./process/... ./util/...

# Copy built web package from the previous stage and build the standalone executable.
COPY --from=builder-web /web/build/ /go/src/timelapse-queue/web/build/
RUN make build

####
# Compose everything into the final minimal image.
####

FROM alpine
WORKDIR /app

# Install runtime dependencies and create mount points before copying the binary
# so the ffmpeg layer stays cached across code rebuilds.
RUN apk add --no-cache ffmpeg libjpeg-turbo tzdata && \
    mkdir -p /mnt/fsroot /mnt/state && \
    chmod 777 /mnt/state

# Use local timezone.
# TODO use system time instead of hardcoded.
ENV TZ=America/Los_Angeles

VOLUME ["/mnt/state"]
EXPOSE 80

COPY --from=builder-go /go/src/timelapse-queue/timelapse-queue /app/
CMD ["./timelapse-queue", "--port", "80", "--port_ssl", "443", "--root", "/mnt/fsroot", "--state_dir", "/mnt/state"]
