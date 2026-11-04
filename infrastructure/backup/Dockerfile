FROM golang:1.26.10-alpine AS build
WORKDIR /src
COPY apps/api/go.mod apps/api/go.sum ./
RUN go mod download
COPY apps/api/cmd/backup ./cmd/backup
RUN CGO_ENABLED=0 go test ./cmd/backup && CGO_ENABLED=0 go build -trimpath -o /backup ./cmd/backup

FROM postgres:17-alpine
COPY --from=build /backup /usr/local/bin/tappix-backup
ENTRYPOINT ["tappix-backup"]
