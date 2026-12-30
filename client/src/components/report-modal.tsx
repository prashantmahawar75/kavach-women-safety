import LocationPicker from "@/components/location-picker";

import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { authHeaders,getAuthToken } from "@/lib/auth-utils";


const reportSchema = z.object({
  incidentType: z.string().min(1, "Incident type is required"),
  location: z.string().min(1, "Location is required"),
  description: z.string().optional(),
  datetime: z.string().min(1, "Date and time is required"),
  anonymous: z.boolean().default(false),
  latitude: z.number().optional(),
  longitude: z.number().optional(),
});

type ReportForm = z.infer<typeof reportSchema>;

interface ReportModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function ReportModal({ isOpen, onClose }: ReportModalProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const form = useForm<ReportForm>({
    resolver: zodResolver(reportSchema),
    defaultValues: {
      incidentType: "",
      location: "",
      description: "",
      datetime: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0,16),
      anonymous: false,
    },
  });

  const reportMutation = useMutation({
    mutationFn: async (data: ReportForm) => {
      const token = getAuthToken();
      const response = await fetch('/api/reports', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(),
        },
        body: JSON.stringify({...data,datetime:new Date(data.datetime).toISOString()}),
      });

      if (!response.ok) {
        throw new Error((await response.json().catch(()=>null))?.message || 'Could not save report. Your draft is still here.');
      }

      return response.json();
    },
    onSuccess: () => {
      toast({
        title: "Report submitted",
        description: "Thank you for helping make our community safer.",
      });
      queryClient.invalidateQueries({ queryKey: ["/api/reports"] });
      queryClient.invalidateQueries({ queryKey: ["/api/zones"] });
      form.reset();
      onClose();
    },
    onError: (error: Error) => {
      toast({
        title: "Failed to submit report",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const onSubmit = (data: ReportForm) => {
    reportMutation.mutate(data);
  };

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="report-dialog w-[calc(100vw-2rem)] max-w-md max-h-[90dvh] overflow-y-auto" aria-describedby="report-dialog-description">
        <DialogHeader>
          <DialogTitle>Report Incident</DialogTitle>
        </DialogHeader>

        <p id="report-dialog-description" className="text-sm text-slate-600">Add an incident and choose its actual location.</p>
        <form
          onSubmit={form.handleSubmit(onSubmit)}
          className="space-y-4 min-w-0 max-w-full"
        >
          <div>
            <Label htmlFor="incidentType">Incident Type</Label>
            <Select onValueChange={(value) => form.setValue("incidentType", value)}>
              <SelectTrigger id="incidentType" data-testid="select-incident-type">
                <SelectValue placeholder="Select type..." />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="harassment">Harassment</SelectItem>
                <SelectItem value="stalking">Stalking</SelectItem>
                <SelectItem value="assault">Assault</SelectItem>
                <SelectItem value="theft">Theft</SelectItem>
                <SelectItem value="other">Other</SelectItem>
              </SelectContent>
            </Select>
            {form.formState.errors.incidentType && (
              <p className="text-sm text-red-600 mt-1">
                {form.formState.errors.incidentType.message}
              </p>
            )}
          </div>

          <div>
            <Label htmlFor="location">Location</Label>
            <div className="flex space-x-2">
              <Input
                id="location"
                {...form.register("location",{onChange:()=>{form.setValue("latitude",undefined);form.setValue("longitude",undefined);}})}
                placeholder="Enter address or choose a point below"
                className="flex-1"
                data-testid="input-location"
              />

            </div>
            {isOpen && <LocationPicker title="Incident location" value={form.watch("latitude")!=null&&form.watch("longitude")!=null?{latitude:form.watch("latitude")!,longitude:form.watch("longitude")!,source:"manual"}:null} onChange={point => { form.setValue("latitude", point.latitude); form.setValue("longitude", point.longitude); form.setValue("location", point.latitude.toFixed(5) + ", " + point.longitude.toFixed(5), { shouldValidate: true }); }}/>}
            {form.formState.errors.location && (
              <p className="text-sm text-red-600 mt-1">
                {form.formState.errors.location.message}
              </p>
            )}
          </div>

          <div>
            <Label htmlFor="description">Description</Label>
            <Textarea maxLength={3000}
              id="description"
              {...form.register("description")}
              placeholder="Describe the incident..."
              className="resize-none"
              rows={3}
              data-testid="textarea-description"
            />
          </div>

          <div>
            <Label htmlFor="datetime">Date & Time</Label>
            <Input
              id="datetime"
              type="datetime-local" className="min-w-0 max-w-full w-full"
              {...form.register("datetime")}
              data-testid="input-datetime"
            />
            {form.formState.errors.datetime && (
              <p className="text-sm text-red-600 mt-1">
                {form.formState.errors.datetime.message}
              </p>
            )}
          </div>

          <div className="flex items-center space-x-2">
            <Checkbox
              id="anonymous"
              checked={form.watch("anonymous")}
              onCheckedChange={(checked) => form.setValue("anonymous", !!checked)}
              data-testid="checkbox-anonymous"
            />
            <Label htmlFor="anonymous" className="text-sm">
              Hide my identity in the review dashboard and exports
            </Label>
          </div>

          <p className="text-xs text-slate-600">Your account retains a private report history. Public map locations are approximate.</p>
          <div className="flex flex-wrap gap-2 pt-4">
            <Button
              type="button"
              variant="outline"
              className="flex-1"
              onClick={onClose}
              data-testid="button-cancel-report"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              className="flex-1"
              disabled={reportMutation.isPending}
              data-testid="button-submit-report"
            >
              {reportMutation.isPending ? "Submitting..." : "Submit Report"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
