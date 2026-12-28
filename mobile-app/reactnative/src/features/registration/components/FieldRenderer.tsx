// Maps a RegistrationField's `type` to the app's existing inputs:
//   text/email/tel/number/url/textarea → TextInputField
//   date                               → DatePickerField
//   select                             → SelectField
//   checkbox                           → CheckboxField (this file)
//   multi_select                       → MultiSelectField (this file)
//   file                               → FileField (this file, expo pickers)
//   password                           → not rendered (account handled by auth)

import Check from 'lucide-react-native/icons/check';
import FileCheck2 from 'lucide-react-native/icons/file-check-corner';
import Paperclip from 'lucide-react-native/icons/paperclip';
import X from 'lucide-react-native/icons/x';
import React from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import TextInputField from '@/components/TextInputField';
import SelectField from '@/components/SelectField';
import DatePickerField from '@/components/DatePickerField';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import type { RegistrationField, UploadedFileValue } from '../types/registration.types';
import { pickFileForField } from '../utils/filePicker';
import { villageSuggestionsFor } from '../utils/localityOptions';
import { uploadFailureMessage } from '../utils/uploadFailureMessage';

interface Props {
  field: RegistrationField;
  value: unknown;
  error?: string;
  onChange: (key: string, value: unknown) => void;
  // Upload runner injected by the wizard so React Query owns the request.
  onUpload: (file: { uri: string; name: string; mimeType: string }) => Promise<UploadedFileValue>;
}

export default function FieldRenderer(props: Props) {
  const node = renderField(props);
  if (!node || !props.field.readOnly || !props.field.helpText) return node;
  // A locked field shows its value, so `helpText` never reaches the placeholder
  // — say WHY it is locked underneath it instead, or it just looks broken.
  return (
    <View>
      {node}
      <Text style={styles.lockedNote}>{props.field.helpText}</Text>
    </View>
  );
}

function renderField({ field, value, error, onChange, onUpload }: Props) {
  switch (field.type) {
    case 'password':
      // Account credentials are handled by the app's auth, not the wizard.
      return null;

    case 'textarea':
      return (
        <TextInputField
          label={labelText(field)}
          value={asString(value)}
          onChangeText={(t) => onChange(field.key, t)}
          placeholder={field.placeholder ?? field.helpText}
          editable={!field.readOnly}
          error={error}
          multiline
          numberOfLines={4}
          textAlignVertical="top"
        />
      );

    case 'number':
      return (
        <TextInputField
          label={labelText(field)}
          value={asString(value)}
          onChangeText={(t) => onChange(field.key, t.replace(/[^0-9.]/g, ''))}
          placeholder={field.placeholder ?? field.helpText}
          editable={!field.readOnly}
          error={error}
          keyboardType="numeric"
        />
      );

    case 'email':
    case 'tel':
    case 'url':
    case 'text': {
      const input = (
        <TextInputField
          label={labelText(field)}
          value={asString(value)}
          onChangeText={(t) => onChange(field.key, t)}
          placeholder={field.placeholder ?? field.helpText}
          editable={!field.readOnly}
          error={error}
          keyboardType={field.type === 'email' ? 'email-address' : field.type === 'tel' ? 'phone-pad' : field.type === 'url' ? 'url' : 'default'}
          autoCapitalize={field.type === 'email' || field.type === 'url' ? 'none' : 'sentences'}
        />
      );
      const suggestions = villageSuggestionsFor(field);
      if (suggestions.length === 0) return input;
      // The published quarters of the chosen LGA, tappable without opening a picker —
      // the RN equivalent of the web wizard's <datalist>. The box stays editable on
      // purpose: a quarter spelled differently at home must still be typeable, which
      // is why this is a text field with suggestions and not a select.
      const picked = asString(value);
      return (
        <View>
          {input}
          <View style={styles.suggestBlock}>
            <Text style={styles.suggestionsNote}>Quarters published for this area</Text>
            <View style={styles.chipWrap}>
              {suggestions.map((name) => {
                const active = picked === name;
                return (
                  <Pressable
                    key={name}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => onChange(field.key, name)}
                    style={[styles.chip, active && styles.chipOn]}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextOn]}>{name}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        </View>
      );
    }

    case 'date':
      return (
        <DatePickerField
          label={labelText(field)}
          value={asString(value) || undefined}
          onChange={(iso) => onChange(field.key, iso)}
          error={error}
        />
      );

    case 'select':
      return (
        <SelectField
          label={labelText(field)}
          value={asString(value) || undefined}
          options={field.options ?? []}
          onChange={(v) => onChange(field.key, v)}
          error={error}
          // `readOnly` means the account owns the answer; `disabled` means the list it
          // would show is still waiting on another field. Either way the sheet must not
          // open onto nothing.
          disabled={field.readOnly || field.disabled === true}
          placeholder={field.placeholder ?? 'Select an option'}
        />
      );

    case 'checkbox':
      return (
        <CheckboxField
          label={labelText(field)}
          checked={value === true}
          onToggle={() => onChange(field.key, !(value === true))}
          error={error}
        />
      );

    case 'multi_select':
      return (
        <MultiSelectField
          label={labelText(field)}
          options={field.options ?? []}
          selected={Array.isArray(value) ? (value as string[]) : []}
          onChange={(next) => onChange(field.key, next)}
          error={error}
        />
      );

    case 'file':
      return (
        <FileField
          field={field}
          value={value as UploadedFileValue | undefined}
          error={error}
          onUpload={onUpload}
          onChange={(v) => onChange(field.key, v)}
        />
      );

    default:
      return (
        <View style={styles.unsupported}>
          <Text style={styles.unsupportedText}>
            Unsupported field "{field.label}" ({field.type})
          </Text>
        </View>
      );
  }
}

function labelText(field: RegistrationField): string {
  return field.required ? `${field.label} *` : field.label;
}

function asString(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'boolean') return value ? 'true' : '';
  return String(value);
}

function CheckboxField({ label, checked, onToggle, error }: { label: string; checked: boolean; onToggle: () => void; error?: string }) {
  return (
    <View style={styles.wrapper}>
      <Pressable style={styles.checkRow} onPress={onToggle} accessibilityRole="checkbox" accessibilityState={{ checked }}>
        <View style={[styles.checkBox, checked && styles.checkBoxOn, !!error && styles.checkBoxError]}>
          {checked && <Check size={15} color={Colors.onPrimary} strokeWidth={3} />}
        </View>
        <Text style={styles.checkLabel}>{label}</Text>
      </Pressable>
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

function MultiSelectField({ label, options, selected, onChange, error }: { label: string; options: string[]; selected: string[]; onChange: (next: string[]) => void; error?: string }) {
  const toggle = (opt: string) => {
    onChange(selected.includes(opt) ? selected.filter((s) => s !== opt) : [...selected, opt]);
  };
  return (
    <View style={styles.wrapper}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.chipWrap}>
        {options.map((opt) => {
          const on = selected.includes(opt);
          return (
            <Pressable key={opt} onPress={() => toggle(opt)} style={[styles.chip, on && styles.chipOn]}>
              {on && <Check size={13} color={Colors.onPrimary} strokeWidth={3} />}
              <Text style={[styles.chipText, on && styles.chipTextOn]}>{opt}</Text>
            </Pressable>
          );
        })}
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

function FileField({ field, value, error, onUpload, onChange }: { field: RegistrationField; value?: UploadedFileValue; error?: string; onUpload: Props['onUpload']; onChange: (v: UploadedFileValue | undefined) => void }) {
  const [busy, setBusy] = React.useState(false);
  const [localError, setLocalError] = React.useState<string | undefined>();

  const handlePick = async () => {
    setLocalError(undefined);
    const picked = await pickFileForField(field.accept);
    if (!picked) return;
    setBusy(true);
    try {
      const uploaded = await onUpload(picked);
      onChange(uploaded);
    } catch (error) {
      setLocalError(uploadFailureMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.wrapper}>
      <Text style={styles.label}>{labelText(field)}</Text>
      {value?.previewUrl ? (
        <View style={[styles.fileRow, styles.fileRowDone]}>
          <FileCheck2 size={18} color={Colors.teal} />
          <Text style={styles.fileName} numberOfLines={1}>{value.fileName || 'Uploaded file'}</Text>
          <Pressable onPress={() => onChange(undefined)} hitSlop={8}>
            <X size={16} color={Colors.onSurfaceVariant} />
          </Pressable>
        </View>
      ) : (
        <Pressable style={[styles.fileRow, (!!error || !!localError) && styles.fileRowError]} onPress={handlePick} disabled={busy}>
          {busy ? <ActivityIndicator size="small" color={Colors.primary} /> : <Paperclip size={18} color={Colors.primary} />}
          <Text style={styles.filePlaceholder}>{busy ? 'Uploading…' : 'Tap to choose a file'}</Text>
        </Pressable>
      )}
      {field.accept ? <Text style={styles.helpText}>Accepted: {field.accept}</Text> : null}
      {(error || localError) ? <Text style={styles.error}>{error ?? localError}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { marginBottom: Spacing.md },
  label: { ...Typography.labelMd, color: Colors.onSurface, marginBottom: Spacing.xs },
  helpText: { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: Spacing.xs },
  // TextInputField already carries a bottom margin, so the caption sits back up into
  // it instead of adding a second gap under the box.
  suggestionsNote: { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: -Spacing.sm, marginBottom: Spacing.xs },
  suggestBlock: { marginBottom: Spacing.md },
  error: { ...Typography.labelSm, color: Colors.error, marginTop: Spacing.xs },

  checkRow: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm },
  checkBox: {
    width: 24, height: 24, borderRadius: Radius.sm, borderWidth: 1.5,
    borderColor: Colors.outline, alignItems: 'center', justifyContent: 'center', marginTop: 1,
  },
  checkBoxOn: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  checkBoxError: { borderColor: Colors.error },
  checkLabel: { ...Typography.bodyMd, color: Colors.onSurface, flex: 1, lineHeight: 22 },

  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm },
  chip: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingVertical: 8, paddingHorizontal: 14, borderRadius: Radius.full,
    backgroundColor: Colors.surfaceContainerLow, borderWidth: 1.5, borderColor: Colors.outlineVariant,
  },
  chipOn: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  chipText: { ...Typography.labelMd, color: Colors.onSurface },
  chipTextOn: { color: Colors.onPrimary },

  fileRow: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
    height: 56, paddingHorizontal: Spacing.md, borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceContainerLow, borderWidth: 1.5, borderColor: Colors.outlineVariant,
  },
  fileRowDone: { borderColor: Colors.teal, borderStyle: 'solid' },
  fileRowError: { borderColor: Colors.error },
  filePlaceholder: { ...Typography.bodyMd, color: Colors.onSurfaceVariant, flex: 1 },
  fileName: { ...Typography.bodyMd, color: Colors.onSurface, flex: 1 },

  lockedNote: {
    ...Typography.caption,
    color: Colors.onSurfaceVariant,
    marginTop: -Spacing.sm,
    marginBottom: Spacing.md,
  },
  unsupported: {
    padding: Spacing.md, borderRadius: Radius.md, backgroundColor: Colors.errorContainer, marginBottom: Spacing.md,
  },
  unsupportedText: { ...Typography.labelSm, color: Colors.error },
});
