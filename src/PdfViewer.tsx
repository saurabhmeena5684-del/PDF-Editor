import { useEffect, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import Tesseract from "tesseract.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.mjs",
  import.meta.url
).toString();

interface Props {
  file: File;
}

export default function PdfViewer({ file }: Props) {
  const [imageSrc, setImageSrc] = useState("");
  const [pdfText, setPdfText] = useState("Loading...");
  const [amounts, setAmounts] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const loadPdf = async () => {
      try {
        setLoading(true);
        setAmounts([]);

        const data = await file.arrayBuffer();

        const pdf = await pdfjsLib.getDocument({
          data,
        }).promise;

        const page = await pdf.getPage(1);

        // ======================
        // FIRST TRY PDF TEXT
        // ======================

        const textContent = await page.getTextContent();

        const extractedText = textContent.items
          .map((item: any) => item.str)
          .join(" ");

        console.log("PDF TEXT:");
        console.log(extractedText);

        let finalText = extractedText;

        // ======================
        // IF PDF TEXT EMPTY => OCR
        // ======================

        if (finalText.trim().length < 20) {
          console.log("Running OCR...");

          const viewport = page.getViewport({
            scale: 3,
          });

          const canvas = document.createElement("canvas");

          const context = canvas.getContext("2d");

          if (!context) return;

          canvas.width = viewport.width;
          canvas.height = viewport.height;

          await page.render({
            canvas,
            canvasContext: context,
            viewport,
          } as any).promise;

          const img = canvas.toDataURL("image/png");

          setImageSrc(img);

          const result = await Tesseract.recognize(
            img,
            "eng"
          );

          finalText = result.data.text;
        } else {
          const viewport = page.getViewport({
            scale: 2,
          });

          const canvas = document.createElement("canvas");

          const context = canvas.getContext("2d");

          if (!context) return;

          canvas.width = viewport.width;
          canvas.height = viewport.height;

          await page.render({
            canvas,
            canvasContext: context,
            viewport,
          } as any).promise;

          setImageSrc(
            canvas.toDataURL("image/png")
          );
        }

        setPdfText(finalText);

        // ======================
        // AMOUNT DETECTION
        // ======================

        const amountRegex =
          /\b\d+(?:,\d{3})*(?:\.\d{2})\b/g;

        const foundAmounts =
          finalText.match(amountRegex) || [];

        const uniqueAmounts = [
          ...new Set(foundAmounts),
        ];

        console.log("AMOUNTS FOUND:");
        console.log(uniqueAmounts);

        setAmounts(uniqueAmounts);
      } catch (error) {
        console.error(error);
      } finally {
        setLoading(false);
      }
    };

    loadPdf();
  }, [file]);

  return (
    <div style={{ marginTop: 20 }}>
      {imageSrc && (
        <img
          src={imageSrc}
          alt="PDF Page"
          style={{
            width: "100%",
            border: "1px solid #444",
          }}
        />
      )}

      <div
        style={{
          marginTop: 20,
          border: "1px solid #444",
          padding: 10,
          maxHeight: 300,
          overflow: "auto",
          whiteSpace: "pre-wrap",
        }}
      >
        <h3>Extracted Text</h3>

        {loading
          ? "Processing..."
          : pdfText}
      </div>

      <div
        style={{
          marginTop: 20,
          border: "1px solid #444",
          padding: 10,
        }}
      >
        <h3>Detected Amounts</h3>

        {amounts.length === 0 ? (
          <div>No amounts found</div>
        ) : (
          amounts.map((amount, index) => (
            <div key={index}>
              ₹ {amount}
            </div>
          ))
        )}
      </div>
    </div>
  );
}