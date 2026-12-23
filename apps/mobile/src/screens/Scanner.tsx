import { CameraView, useCameraPermissions } from "expo-camera";
import { useRef } from "react";
import { StyleSheet } from "react-native";
import { Button, Label } from "../ui/kit";

/** The camera, looking for one QR code. */
export function Scanner({ onCode }: { onCode: (text: string) => void }) {
  const [permission, ask] = useCameraPermissions();
  const isDone = useRef(false);
  if (!permission) return null;
  if (!permission.granted)
    return permission.canAskAgain ? (
      <Button kind="main" onPress={ask}>
        Allow the camera
      </Button>
    ) : (
      <Label>
        The camera is off for W Code in this phone's settings. You can type the code instead.
      </Label>
    );
  return (
    <CameraView
      style={styles.camera}
      barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
      onBarcodeScanned={({ data }) => {
        if (isDone.current) return;
        isDone.current = true;
        onCode(data);
      }}
    />
  );
}
const styles = StyleSheet.create({ camera: { aspectRatio: 1, borderRadius: 12, overflow: "hidden" } });
