import { useI18n } from "../i18n";
import { ArrowRightIcon, BookIcon, SparkIcon } from "./icons";
import { Button, Card, PageHeader } from "./ui";

/**
 * Study hub: openings and puzzles live behind one calm page instead of two
 * top-bar icons. The deep views keep their own state; this is only the door.
 */
export function StudyView({
  username,
  onOpenOpenings,
  onOpenPuzzles,
  onGoPlayers,
}: {
  username: string;
  onOpenOpenings: () => void;
  onOpenPuzzles: () => void;
  onGoPlayers: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="mx-auto w-full max-w-5xl">
      <PageHeader
        eyebrow={t("studyEyebrow")}
        title={t("studyTitle")}
        subtitle={t("studySubtitle")}
      />

      {!username && (
        <Card className="mb-6 flex flex-wrap items-center justify-between gap-4 p-5">
          <p className="text-sm text-ink-mute">{t("studyNeedPlayer")}</p>
          <Button variant="primary" onClick={onGoPlayers}>
            {t("goPlayers")}
          </Button>
        </Card>
      )}

      <div className="grid gap-5 md:grid-cols-2">
        <Card className="group flex flex-col p-6 transition hover:border-line-strong">
          <div className="mb-5 flex h-11 w-11 items-center justify-center rounded-full bg-accent-soft text-accent">
            <BookIcon size={21} />
          </div>
          <h2 className="font-display text-2xl tracking-tight text-ink">{t("studyOpeningsTitle")}</h2>
          <p className="mt-2 flex-1 text-sm leading-relaxed text-ink-mute">{t("studyOpeningsBody")}</p>
          <div className="mt-6">
            <Button variant="primary" onClick={onOpenOpenings} disabled={!username}>
              {t("studyOpen")} <ArrowRightIcon size={15} />
            </Button>
          </div>
        </Card>

        <Card className="group flex flex-col p-6 transition hover:border-line-strong">
          <div className="mb-5 flex h-11 w-11 items-center justify-center rounded-full bg-accent-soft text-accent">
            <SparkIcon size={21} />
          </div>
          <h2 className="font-display text-2xl tracking-tight text-ink">{t("studyPuzzlesTitle")}</h2>
          <p className="mt-2 flex-1 text-sm leading-relaxed text-ink-mute">{t("studyPuzzlesBody")}</p>
          <div className="mt-6">
            <Button variant="primary" onClick={onOpenPuzzles} disabled={!username}>
              {t("studyOpen")} <ArrowRightIcon size={15} />
            </Button>
          </div>
        </Card>
      </div>
    </div>
  );
}
