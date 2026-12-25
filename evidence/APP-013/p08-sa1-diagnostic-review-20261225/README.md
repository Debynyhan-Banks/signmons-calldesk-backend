# APP-013 / 3A / P08 / SA1 · Diagnostic inputs for review

**Local review only. Release disabled. No external authority or spend.** This directory has no installer, start command, reservation, approval, image or upload. Keep it separate from all historical operational paths.

The source for this review is [572bb3b](https://github.com/Debynyhan-Banks/signmons-calldesk-backend/commit/572bb3bc1f813c4428f68cda0534e260ca8eb3ef). The checkout containing this directory is a later review commit. The application and authentication inputs remain pinned to that source.

| Evidence | What to inspect |
| --- | --- |
| [review.json](review.json) | Authority, old and proposed SHA-256 values, the ten changed application paths and the transport change |
| [build-inputs.json](build-inputs.json) | Complete 417-file Git blob, mode, size and SHA-256 inventory for the revised source archive |
| [line-replacements.json](line-replacements.json) | Before and after text for seven provenance constants or checks and 53 digest references across ten manifests |

The candidate has 13 changed paths relative to the source above. The transport change itself is already committed. Its old hash remains in the historical manifests by design. The candidate binds both the transport and revised application together. The SHA-256 of the proposed path-to-digest map uses sorted compact JSON, with no trailing newline. Each projected file is hashed as raw bytes.

## Reproduce offline

Run from this directory in the full backend checkout, with both source commits available. The first command needs only local Git and Python. It prints the digests of the three records only after reproducing and checking every byte. The tests also check the 20 local restoration pins, including existing build outputs and installed PostgreSQL client files. Missing inputs cause failure. No command installs anything.

```sh
python3 -I -B verify.py
python3 -I -B -m unittest discover -s . -v
```

The test mirror is private and removed after the run. It checks the original release and HTTPS validators and exercises 14 original release tests with synthetic inputs. The Dockerfile rendering test uses a fixture digest. The real base image and builder remain unqualified. The recorded source digest is for the deterministic USTAR/gzip archive before any transformation. No build was submitted.

## Review boundary

Read the governance diagnostic review on the paired recovery branch before any further decision. The old native launch still rejects the changed transport. The projected source check reached a path specific to the designated Mac. A local runtime inventory match does not confirm that Mac, the installed SDK, cloud permissions, authentication or payment. Preserve original records. Rollback simply discards this review directory and its handoff entry.
