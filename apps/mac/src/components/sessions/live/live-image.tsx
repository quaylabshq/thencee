import { createContext, useContext, useEffect, useRef, useState } from "react";
import { defaultUrlTransform, type UrlTransform } from "react-markdown";
import { Button } from "../../ui/button.js";
import { ImagePreview } from "../../ui/image-preview.js";
import { isWebLink, WebLink } from "../../ui/web-link.js";
import { live, type Scope } from "./session.js";

type ImageRequest = {
  scope: Scope;
  localId?: string;
  position: number;
  text: string;
};

export const ImageTurn = createContext<ImageRequest | undefined>(undefined);
export const InLink = createContext(false);

const raster =
  /^data:image\/(?:png|jpeg|gif|webp);base64,[a-zA-Z0-9+/]+={0,2}$/;

export const imageUrlTransform: UrlTransform = (url, key, node) => {
  if (
    node.tagName === "img" &&
    key === "src" &&
    (url.startsWith("file:///") || raster.test(url))
  )
    return url;
  return defaultUrlTransform(url);
};

export function LiveImage({ src, alt }: { src?: string; alt?: string }) {
  const turn = useContext(ImageTurn);
  const linked = useContext(InLink);
  const label = alt?.trim() || "Image";
  if (isWebLink(src))
    return linked ? label : <WebLink href={src}>{label}</WebLink>;
  const embedded = src && raster.test(src);
  if (
    !turn ||
    !src ||
    (!embedded &&
      (!turn.localId ||
        src.startsWith("//") ||
        (!src.startsWith("file:///") && /^[a-z][a-z\d+.-]*:/i.test(src))))
  )
    return (
      <span className="live-image-status">{label} · Image unavailable</span>
    );

  return (
    <ReplyImage
      key={JSON.stringify([turn.scope, turn.localId, turn.position, src])}
      turn={turn}
      src={src}
      label={label}
      linked={linked}
    />
  );
}

type PictureProps = { src: string; label: string; linked: boolean };

function ReplyImage({
  turn: { scope, localId, position, text },
  src,
  label,
  linked,
}: PictureProps & { turn: ImageRequest }) {
  const target = useRef<HTMLSpanElement>(null);
  const [result, setResult] = useState<string | null>();
  const [attempt, retry] = useState(0);

  useEffect(() => {
    let active = true;
    function load() {
      const input = src.startsWith("data:")
        ? { src }
        : { localId, position, text, src };
      void live<string>(scope, "preview-image", input).then(
        (data) => {
          if (active) setResult(raster.test(data) ? data : null);
        },
        () => {
          if (active) setResult(null);
        },
      );
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!active || !entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        load();
      },
      { rootMargin: "300px" },
    );
    observer.observe(target.current!);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [scope, localId, position, text, src, attempt]);

  return (
    <span ref={target} className="live-project-image">
      {result === undefined ? (
        <span className="live-image-status" role="status">
          Loading {label}…
        </span>
      ) : result === null ? (
        <span className="live-image-status">
          {label} · Image unavailable
          {!linked && (
            <Button
              size="sm"
              onClick={() => {
                setResult(undefined);
                retry(attempt + 1);
              }}
            >
              Retry
            </Button>
          )}
        </span>
      ) : (
        <Picture
          src={result}
          label={label}
          linked={linked}
          onError={() => setResult(null)}
        />
      )}
    </span>
  );
}

function Picture({
  src,
  label,
  linked,
  onError,
}: PictureProps & { onError: () => void }) {
  const [preview, show] = useState(false);
  const image = (
    <img
      className="live-image"
      src={src}
      alt={label}
      decoding="async"
      onError={onError}
    />
  );
  if (linked) return image;
  return (
    <>
      <Button
        className="live-image-button"
        variant="tertiary"
        aria-label={`Preview image: ${label}`}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          show(true);
        }}
      >
        {image}
      </Button>
      {preview && (
        <ImagePreview label={label} src={src} onClose={() => show(false)} />
      )}
    </>
  );
}
