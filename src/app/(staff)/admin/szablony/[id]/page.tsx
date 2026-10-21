import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/ui/action-form";
import { Card, Page, ScreenHeader } from "@/components/ui/layout";
import { requireAdmin } from "@/server/auth/next";
import { isDomainError } from "@/server/errors";
import { getTemplate } from "@/server/messaging/template-admin";
import { resetTemplateAction } from "../actions";
import { TemplateEditor } from "./template-editor";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.templates");
  return { title: t("editTitle") };
}

export default async function EditTemplatePage({ params }: PageProps<"/admin/szablony/[id]">) {
  const actor = await requireAdmin();
  const { id } = await params;
  let data;
  try {
    data = await getTemplate(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("admin.templates");
  const tm = await getTranslations("customer.messages.channel");
  const { template, rules } = data;
  const isDefault = rules.defaultText && rules.defaultText.body === template.bodyPl && (rules.defaultText.subject ?? null) === (template.subject ?? null);
  return (
    <Page narrow>
      <ScreenHeader
        eyebrow={`${tm(template.channel)} · ${template.kind === "operational" ? t("kindOperational") : t("kindMarketing")}`}
        title={template.labelPl}
        lead={<code>{template.key}</code>}
      />
      <div className="space-y-6">
        <TemplateEditor
          key={template.updatedAt.toISOString()}
          id={template.id}
          channel={template.channel}
          initial={{ subject: template.subject, body: template.bodyPl, active: template.active }}
          rules={{ allowed: rules.allowed, oneToOne: rules.oneToOne, hasSubject: rules.hasSubject, canDeactivate: rules.canDeactivate }}
        />
        {rules.defaultText && !isDefault && (
          <Card>
            <p className="label mb-2 text-muted">{t("defaultText")}</p>
            {rules.defaultText.subject && <p className="font-bold">{rules.defaultText.subject}</p>}
            <p className="mb-3 whitespace-pre-line text-muted">{rules.defaultText.body}</p>
            <ActionForm action={resetTemplateAction} submitLabel={t("reset")} variant="ghost" confirm={t("resetConfirm")}>
              <input type="hidden" name="id" value={template.id} />
            </ActionForm>
          </Card>
        )}
      </div>
    </Page>
  );
}
