export function parts(version) {
  if (!/^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/.test(version))
    throw Error('请输入三段稳定版本号，如 0.1.3');
  const values = version.split('.').map(Number);
  if (values.some(n=>n>65535)) throw Error('版本字段超出范围');
  return values;
}

export function compare(a,b) {
  const x = parts(a), y = parts(b);
  return x[0]-y[0] || x[1]-y[1] || x[2]-y[2];
}

export function validate(version, source, tags) {
  if (compare(version,source)<0 || tags.some(t=>/^v\d+\.\d+\.\d+$/.test(t) && compare(version,t.slice(1))<=0))
    throw Error('版本须高于已发布标签且不低于源码版本');
}
