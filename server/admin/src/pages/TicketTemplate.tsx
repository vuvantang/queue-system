import { useState, useEffect, useRef, useCallback } from 'react';
import { Box, Flex, Heading, Text, Button, Card, Badge, Skeleton } from '@radix-ui/themes';
import * as api from '../api';

const PREVIEW_DEBOUNCE_MS = 600;
const HEADER_LINE = '#let d = json(bytes(sys.inputs.data))';

function formatError(e: api.TemplateError): string {
  if (e.line == null) return e.message;
  return e.column != null ? `Dòng ${e.line}, cột ${e.column}: ${e.message}` : `Dòng ${e.line}: ${e.message}`;
}

export default function TicketTemplateTab() {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saved, setSaved] = useState('');
  const [text, setText] = useState('');
  const [isDefault, setIsDefault] = useState(true);
  const [fields, setFields] = useState<string[]>([]);
  const [logoWarning, setLogoWarning] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [rendering, setRendering] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  const gutterRef = useRef<HTMLDivElement>(null);
  const reqId = useRef(0);
  const lastPreviewed = useRef<string | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Invalidate in-flight previews and pending flash on unmount
  useEffect(() => () => {
    reqId.current++;
    if (flashTimer.current) clearTimeout(flashTimer.current);
  }, []);

  // Revoke the displayed blob URL when replaced and on unmount
  useEffect(() => {
    if (!previewUrl) return;
    return () => URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  const runPreview = useCallback(async (template: string) => {
    const id = ++reqId.current;
    lastPreviewed.current = template;
    setRendering(true);
    try {
      const res = await api.previewTicketTemplate(template);
      if (id !== reqId.current) {
        if (res.ok) URL.revokeObjectURL(res.url);
        return;
      }
      if (res.ok) {
        setPreviewUrl(res.url);
        setErrors([]);
      } else {
        setErrors(res.errors.map(formatError));
      }
    } catch (err: any) {
      if (id === reqId.current) setErrors([err.message || 'Không xem trước được']);
    } finally {
      if (id === reqId.current) setRendering(false);
    }
  }, []);

  const load = useCallback(async () => {
    try {
      const info = await api.getTicketTemplate();
      setSaved(info.template);
      setText(info.template);
      setIsDefault(info.isDefault);
      setFields(info.fields);
      setLogoWarning(info.logoWarning);
      setLoadError('');
      runPreview(info.template);
    } catch (err: any) {
      setLoadError(err.message || 'Không tải được mẫu phiếu');
    } finally {
      setLoading(false);
    }
  }, [runPreview]);

  useEffect(() => { load(); }, [load]);

  // Debounced live preview while typing
  useEffect(() => {
    if (loading || loadError || text === lastPreviewed.current) return;
    const t = setTimeout(() => runPreview(text), PREVIEW_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [text, loading, loadError, runPreview]);

  const flash = (m: string) => {
    setMsg(m);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setMsg(''), 2500);
  };

  const dirty = text !== saved;
  const hasErrors = errors.length > 0;

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.saveTicketTemplate(text);
      setSaved(text);
      setIsDefault(false);
      flash('Đã lưu mẫu phiếu');
    } catch (err: any) {
      if (err instanceof api.TemplateErrorsError) setErrors(err.errors.map(formatError));
      else flash(err.message || 'Lưu thất bại');
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    if (!confirm('Khôi phục mẫu phiếu mặc định? Mẫu hiện tại sẽ bị xóa.')) return;
    try {
      await api.resetTicketTemplate();
      await load();
      flash('Đã khôi phục mẫu mặc định');
    } catch (err: any) {
      flash(err.message || 'Khôi phục thất bại');
    }
  };

  if (loading) return <Skeleton height="320px" />;
  if (loadError) return <Text color="red" size="2">{loadError}</Text>;

  const lineCount = text.split('\n').length;
  const gutter = Array.from({ length: lineCount }, (_, i) => i + 1).join('\n');

  return (
    <Flex direction="column" gap="4">
      <Flex align="center" gap="3" wrap="wrap">
        <Heading size="4">Mẫu phiếu in</Heading>
        <Badge color={isDefault ? 'gray' : 'blue'}>{isDefault ? 'Mặc định' : 'Tùy chỉnh'}</Badge>
        {dirty && <Badge color="amber">Chưa lưu</Badge>}
      </Flex>

      {logoWarning && <Text size="2" color="amber">{logoWarning}</Text>}

      <Flex gap="4" direction={{ initial: 'column', md: 'row' }} align="start">
        <Box style={{ flex: 1, minWidth: 0, width: '100%' }}>
          <Card>
            <Flex direction="column" gap="3">
              <Flex style={{ border: '1px solid var(--gray-6)', borderRadius: 4, overflow: 'hidden', height: 460 }}>
                <div
                  ref={gutterRef}
                  aria-hidden
                  style={{
                    overflow: 'hidden', whiteSpace: 'pre', textAlign: 'right', userSelect: 'none',
                    padding: '8px 8px 24px 12px', background: 'var(--gray-3)', color: 'var(--gray-10)',
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 13, lineHeight: '20px',
                  }}
                >{gutter}</div>
                <textarea
                  value={text}
                  onChange={e => setText(e.target.value)}
                  onScroll={e => { if (gutterRef.current) gutterRef.current.scrollTop = e.currentTarget.scrollTop; }}
                  spellCheck={false}
                  wrap="off"
                  aria-label="Mã mẫu phiếu Typst"
                  style={{
                    flex: 1, minWidth: 0, resize: 'none', border: 'none', outline: 'none', padding: 8,
                    background: 'transparent', color: 'var(--gray-12)', whiteSpace: 'pre', overflow: 'auto',
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 13, lineHeight: '20px',
                  }}
                />
              </Flex>

              <Flex gap="2" wrap="wrap" align="center">
                <Button onClick={handleSave} disabled={!dirty || hasErrors || saving}>
                  {saving ? 'Đang lưu...' : 'Lưu'}
                </Button>
                <Button variant="soft" color="gray" onClick={() => setText(saved)} disabled={!dirty}>Hủy thay đổi</Button>
                <Button variant="soft" onClick={() => runPreview(text)} disabled={rendering}>Xem trước</Button>
                <Button variant="soft" color="red" onClick={handleReset} disabled={isDefault && !dirty}>
                  Khôi phục mẫu mặc định
                </Button>
                {msg && <Text size="2" color="green">{msg}</Text>}
              </Flex>

              {hasErrors && (
                <Box role="alert" style={{ background: 'var(--red-3)', border: '1px solid var(--red-7)', borderRadius: 4, padding: 10 }}>
                  <Flex direction="column" gap="1">
                    {errors.map((e, i) => (
                      <Text key={i} size="2" color="red" style={{ fontFamily: 'ui-monospace, Menlo, monospace', whiteSpace: 'pre-wrap' }}>{e}</Text>
                    ))}
                  </Flex>
                </Box>
              )}

              <Box>
                <Text size="2" weight="medium">Biến dữ liệu</Text>
                <Flex gap="2" wrap="wrap" mt="1">
                  {fields.map(f => <Badge key={f} variant="soft" style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>d.{f}</Badge>)}
                </Flex>
                <Text as="p" size="1" color="gray" mt="2">
                  Dòng mở đầu của mẫu: <code>{HEADER_LINE}</code>
                </Text>
              </Box>
            </Flex>
          </Card>
        </Box>

        <Box style={{ flex: 1, minWidth: 0, width: '100%' }}>
          <Card>
            <Text size="2" weight="medium" as="p" mb="2">Xem trước (đúng ảnh máy in nhận)</Text>
            <Box style={{ background: '#fff', border: '1px solid var(--gray-6)', padding: 8, overflow: 'auto', maxHeight: 640, textAlign: 'center' }}>
              {previewUrl ? (
                <img
                  src={previewUrl}
                  alt="Xem trước phiếu in"
                  style={{ maxWidth: '100%', height: 'auto', opacity: hasErrors ? 0.4 : 1, transition: 'opacity 0.15s' }}
                />
              ) : (
                <Text size="2" color="gray">{rendering ? 'Đang dựng...' : 'Chưa có ảnh xem trước'}</Text>
              )}
            </Box>
          </Card>
        </Box>
      </Flex>
    </Flex>
  );
}
