The release pipeline places `SHA256SUMS` here after all platform archives pass
verification. The plugin launcher downloads only the archive matching the plugin
version and checks it against this bundled manifest before installing it atomically
in the per-user cache. The archive includes the native privacy and notification
helpers. The privacy model is installed separately through `setup_privacy`.

For local development, set `YELLO_BIN` to a compiled checkout build or a source
wrapper. A source checkout has no release manifest and does not download an
unrelated global CLI version.
