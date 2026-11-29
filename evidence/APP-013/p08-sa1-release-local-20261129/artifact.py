"""Reconstruct the reviewed archive using committed blobs, never a directory upload."""
import gzip
import io
from pathlib import Path
import subprocess
import tarfile
from contract import HERE, BACKEND, IMAGE_PREFIX, DIGEST, UUID, digest, local_bytes, need, strict_json, matches, resolved_inputs

SOURCE = 'a33d0bedcc3b1386f5c0cbed438daa6bccadc716'
SHA256 = 'b98b4f0f77d44e4f258b29dd140a6111627e4767bc1c9b2fdd624bf1cb58a6bf'
SIZE = 610516


def reconstruct(repo=BACKEND, manifest=None):
    m = manifest if manifest is not None else strict_json(local_bytes(HERE / 'build-inputs.json'))
    need(set(m) == {'sourceCommit', 'selection', 'files', 'archiveSha256', 'archiveBytes', 'fileCount'} and
         m['sourceCommit'] == SOURCE and m['archiveSha256'] == SHA256 and
         m['archiveBytes'] == SIZE and m['fileCount'] == len(m['files']) == 416, 'ARCHIVE_MANIFEST')
    selected = m['selection']
    need(isinstance(selected, list) and len(selected) == len(set(selected)), 'ARCHIVE_SELECTION')
    archive = io.BytesIO()
    with tarfile.open(fileobj=archive, mode='w', format=tarfile.USTAR_FORMAT) as tar:
        for name, pin in sorted(m['files'].items()):
            path = Path(name)
            need(not path.is_absolute() and '..' not in path.parts and str(path) == name and
                 any(name == item or name.startswith(item + '/') for item in selected), 'ARCHIVE_PATH')
            need(set(pin) == {'gitBlob', 'mode', 'sha256', 'bytes'} and pin['mode'] in (0o644, 0o755), 'ARCHIVE_MODE')
            tree = subprocess.run(['/usr/bin/git', 'ls-tree', SOURCE, '--', name], cwd=repo,
                                  capture_output=True, timeout=5, check=True).stdout.decode()
            need(tree == f'{pin["mode"] | 0o100000:06o} blob {pin["gitBlob"]}\t{name}\n', 'ARCHIVE_TREE')
            raw = subprocess.run(['/usr/bin/git', 'cat-file', 'blob', pin['gitBlob']], cwd=repo,
                                 capture_output=True, timeout=5, check=True).stdout
            need(len(raw) == pin['bytes'] and digest(raw) == pin['sha256'], 'ARCHIVE_BLOB')
            info = tarfile.TarInfo(name); info.size = len(raw); info.mode = pin['mode']
            info.mtime = info.uid = info.gid = 0; info.uname = info.gname = ''
            tar.addfile(info, io.BytesIO(raw))
    out = io.BytesIO()
    with gzip.GzipFile(fileobj=out, mode='wb', filename='', mtime=0) as gz:
        gz.write(archive.getvalue())
    raw = out.getvalue()
    need(len(raw) == SIZE and digest(raw) == SHA256, 'ARCHIVE_DIGEST')
    return raw


def render_upload(node_image, original=None):
    need(matches(r'docker\.io/library/node@sha256:'+DIGEST,node_image),'NODE_IMAGE')
    original=reconstruct() if original is None else original
    need(type(original) is bytes and len(original)==SIZE and digest(original)==SHA256,'ORIGINAL_ARCHIVE')
    output=io.BytesIO(); docker_hash=None; count=0
    with tarfile.open(fileobj=io.BytesIO(original),mode='r:gz') as source, tarfile.open(fileobj=output,mode='w',format=tarfile.USTAR_FORMAT) as target:
        for entry in source:
            need(entry.isfile() and entry.name not in ('','.') and '..' not in Path(entry.name).parts,'UPLOAD_ENTRY')
            raw=source.extractfile(entry).read();count+=1
            if entry.name=='Dockerfile':
                text=raw.decode('utf-8')
                for stage in ('build','runtime'):
                    before='FROM node:22-bookworm-slim AS '+stage+'\n'
                    need(text.count(before)==1,'DOCKERFILE_TRANSFORM')
                    text=text.replace(before,'FROM '+node_image+' AS '+stage+'\n',1)
                raw=text.encode();docker_hash=digest(raw)
            info=tarfile.TarInfo(entry.name);info.size=len(raw);info.mode=entry.mode
            info.mtime=info.uid=info.gid=0;info.uname=info.gname=''
            target.addfile(info,io.BytesIO(raw))
    need(count==416 and docker_hash is not None,'UPLOAD_CONTENTS')
    packed=io.BytesIO()
    with gzip.GzipFile(fileobj=packed,mode='wb',filename='',mtime=0) as stream:stream.write(output.getvalue())
    raw=packed.getvalue();need(len(raw)<=1048576,'UPLOAD_SIZE')
    return raw,{'sha256':digest(raw),'bytes':len(raw),'dockerfileSha256':docker_hash}


def object_name(operation):
    need(matches(UUID,operation),'BUILD_OPERATION')
    return 'source/sa1-'+operation+'.tar.gz'


def build_request(operation, inputs, generation='<OWNED_GENERATION>'):
    resolved_inputs(inputs)
    need(generation=='<OWNED_GENERATION>' or matches(r'[1-9][0-9]{0,24}',generation),'SOURCE_GENERATION')
    tag='sa1-'+operation.replace('-','');name=object_name(operation)
    image=IMAGE_PREFIX+':'+tag
    return {'source':{'storageSource':{'bucket':'signmons_cloudbuild','object':name,'generation':generation}},
            'steps':[{'name':inputs['builder'],'args':['build','-t',image,'.']},
                     {'name':inputs['builder'],'args':['push',image]}],
            'images':[image],'tags':[tag],
            'serviceAccount':'projects/signmons/serviceAccounts/signmons-build@signmons.iam.gserviceaccount.com',
            'timeout':'1200s','queueTtl':'120s','options':{'logging':'CLOUD_LOGGING_ONLY','machineType':'E2_STANDARD_2'}}


def prepared_upload(operation,inputs,original=None):
    resolved_inputs(inputs);raw,pins=render_upload(inputs['node'],original)
    pins['templateSha256']=digest(build_request(operation,inputs))
    return raw,pins
