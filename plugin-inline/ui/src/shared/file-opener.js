// 封装 Antigravity 原生代码视图扩展：com.google.antigravity/toggle-aux-pane (fileView)
const PassthroughSchema = {
  safeParse: (data) => ({ success: true, data }),
};

export function toFileUri(rawPath) {
  if (!rawPath) return '';
  const s = String(rawPath).trim();
  if (/^file:\/\//i.test(s)) return s;
  const normalized = s.replace(/\\/g, '/');
  return normalized.startsWith('/') ? 'file://' + normalized : 'file:///' + normalized;
}

export async function openWorkspaceFile(app, rawPath, { connected = false, toast } = {}) {
  const uri = toFileUri(rawPath);
  if (!uri) {
    toast?.('无效的文件路径');
    return false;
  }
  if (!connected || !app) {
    toast?.(`预览模式：将打开源码 ${rawPath}`);
    return false;
  }
  try {
    const result = await app.request(
      {
        method: 'com.google.antigravity/toggle-aux-pane',
        params: { tabType: 'fileView', uri },
      },
      PassthroughSchema,
    );
    if (result?.isError) {
      toast?.(`当前视图无法直接打开工作区文件（${rawPath}）`);
      return false;
    }
    return true;
  } catch {
    toast?.(`当前视图无法直接打开工作区文件（${rawPath}）`);
    return false;
  }
}
